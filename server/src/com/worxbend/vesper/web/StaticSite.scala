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
final class StaticSite(directory: Path, liveKitBrowserUrl: String):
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
   * blob: URLs, and LiveKit runs its audio worklets from blob: URLs.
   */
  private val pagePolicy: HttpHeader =
    val liveKitOrigins = StaticSite.originsOf(liveKitBrowserUrl).mkString(" ")
    RawHeader(
      "Content-Security-Policy",
      "default-src 'self'; " +
        "base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; " +
        "script-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; " +
        "media-src 'self' blob:; " +
        "font-src 'self'; " +
        s"connect-src 'self' $liveKitOrigins; " +
        "worker-src 'self' blob:",
    )

  require(Files.isRegularFile(index), s"VESPER_WEB_DIR has no index.html: $root")

object StaticSite:
  private val Immutable: List[HttpHeader] = List(RawHeader("Cache-Control", "public, max-age=31536000, immutable"))
  private val NoCache: HttpHeader = RawHeader("Cache-Control", "no-cache")
  private val PagePermissions: HttpHeader =
    RawHeader("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()")

  /** `wss://lk.example.com` gives `wss://lk.example.com https://lk.example.com`. */
  private def originsOf(url: String): List[String] =
    val trimmed = url.stripSuffix("/")
    if trimmed.startsWith("wss://") then List(trimmed, "https://" + trimmed.stripPrefix("wss://"))
    else if trimmed.startsWith("ws://") then List(trimmed, "http://" + trimmed.stripPrefix("ws://"))
    else List(trimmed)
