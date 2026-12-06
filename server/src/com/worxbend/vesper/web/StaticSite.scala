package com.worxbend.vesper.web

import java.nio.file.Files
import java.nio.file.Path

import org.apache.pekko.http.scaladsl.model.HttpHeader
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.RawHeader
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.Route

/**
 * Serves the built single-page app from `directory` (VESPER_WEB_DIR).
 *
 * Files under /assets/ have content hashes in their names, so they are cached for
 * a year as immutable. Any other GET that matches no file gets index.html, which
 * lets the client-side router own paths such as /rooms/{id}; index.html itself is
 * never cached so a deploy takes effect on the next load. The route is mounted
 * after the API, so it only sees paths the API did not answer; an unknown /api or
 * /ws path gets 404 rather than the page.
 */
final class StaticSite(directory: Path, liveKitBrowserUrl: String, storageEndpoint: String):
  private val root: Path = directory.toAbsolutePath.normalize
  private val index: Path = root.resolve("index.html")

  def route: Route =
    get:
      concat(
        pathPrefix("assets"):
          concat(
            respondWithHeaders(StaticSite.Immutable)(getFromDirectory(root.resolve("assets").toString)),
            // A missing asset is a 404, never the page: a script tag must not receive HTML.
            complete(StatusCodes.NotFound),
          )
        ,
        // An unknown API or socket path is a 404, never the page.
        pathPrefix(("api" | "ws") ~ (Slash | PathEnd))(complete(StatusCodes.NotFound)),
        pathSingleSlash(page),
        path("index.html")(page),
        getFromDirectory(root.toString),
        page,
      )

  private def page: Route =
    respondWithHeaders(StaticSite.NoCache, pagePolicy, StaticSite.PagePermissions):
      getFromFile(index.toFile)

  /**
   * Content Security Policy for the app page, the same as the production headers in
   * web/vite.config.ts (securityHeaders(false)). Scripts, styles, and fonts come from
   * this origin (the fonts are bundled); inline styles are allowed because LiveKit
   * and React set style attributes. `connect-src` adds the LiveKit signalling URL
   * (wss and https forms) because the browser talks to LiveKit directly. Media uses
   * blob: URLs, and LiveKit runs its audio worklets from blob: URLs. When object
   * storage is configured, image, media, and connect sources also allow that origin.
   */
  private val pagePolicy: HttpHeader =
    val liveKitOrigins = StaticSite.originsOf(liveKitBrowserUrl).mkString(" ")
    val storage = StaticSite.storageSource(storageEndpoint)
    RawHeader(
      "Content-Security-Policy",
      "default-src 'self'; " +
        "base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; " +
        "script-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:" + storage + "; " +
        "media-src 'self' blob:" + storage + "; " +
        "font-src 'self'; " +
        s"connect-src 'self' $liveKitOrigins" + storage + "; " +
        "worker-src 'self' blob:",
    )

  require(Files.isRegularFile(index), s"VESPER_WEB_DIR has no index.html: $root")

object StaticSite:
  private val Immutable: List[HttpHeader] = List(RawHeader("Cache-Control", "public, max-age=31536000, immutable"))
  private val NoCache: HttpHeader = RawHeader("Cache-Control", "no-cache")
  private val PagePermissions: HttpHeader =
    RawHeader("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()")

  /** A leading space plus the origin, or empty when storage is not configured. */
  private def storageSource(endpoint: String): String =
    originOf(endpoint) match
      case "" => ""
      case origin => " " + origin

  private def originOf(endpoint: String): String =
    scala.util.Try(java.net.URI.create(endpoint)).toOption.filter(isHttpOrigin).map(originText).getOrElse("")

  private def isHttpOrigin(uri: java.net.URI): Boolean =
    httpScheme(uri) && hostToken(uri) && validPort(uri.getPort)

  private def httpScheme(uri: java.net.URI): Boolean =
    val scheme = Option(uri.getScheme).getOrElse("")
    scheme == "http" || scheme == "https"

  private def hostToken(uri: java.net.URI): Boolean =
    Option(uri.getHost).exists(host => host.nonEmpty && host.forall(isHostChar))

  private def isHostChar(ch: Char): Boolean =
    ch.isLetterOrDigit || ch == '.' || ch == '-' || ch == ':'

  private def validPort(port: Int): Boolean =
    port < 0 || (port >= 1 && port <= 65535)

  private def originText(uri: java.net.URI): String =
    Option(uri.getScheme).getOrElse("") + "://" + bracket(Option(uri.getHost).getOrElse("")) + portText(uri.getPort)

  private def bracket(host: String): String =
    if host.contains(':') then "[" + host + "]" else host

  private def portText(port: Int): String =
    if port < 0 then "" else ":" + port.toString

  /** `wss://lk.example.com` gives `wss://lk.example.com https://lk.example.com`. */
  private def originsOf(url: String): List[String] =
    val trimmed = url.stripSuffix("/")
    if trimmed.startsWith("wss://") then List(trimmed, "https://" + trimmed.stripPrefix("wss://"))
    else if trimmed.startsWith("ws://") then List(trimmed, "http://" + trimmed.stripPrefix("ws://"))
    else List(trimmed)
