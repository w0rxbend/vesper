package com.worxbend.vesper.http

import java.net.URI

import org.apache.pekko.event.LoggingAdapter
import org.apache.pekko.http.scaladsl.model.AttributeKeys
import org.apache.pekko.http.scaladsl.model.EntityStreamSizeException
import org.apache.pekko.http.scaladsl.model.HttpHeader
import org.apache.pekko.http.scaladsl.model.HttpMethods
import org.apache.pekko.http.scaladsl.model.HttpRequest
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.RawHeader
import org.apache.pekko.http.scaladsl.server.Directive0
import org.apache.pekko.http.scaladsl.server.Directive1
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.ExceptionHandler
import org.apache.pekko.http.scaladsl.server.RejectionHandler
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.AppConfig

import scala.util.Try

/**
 * Checks that run before any route: the Origin allow-list, the security headers,
 * the client address used for rate limits, and JSON error bodies for rejections
 * and unexpected exceptions.
 */
final class RequestGuards(config: AppConfig, log: LoggingAdapter):
  private val allowed: Set[String] = config.allowedOrigins

  private val baseHeaders: List[HttpHeader] =
    val common = List(
      RawHeader("X-Content-Type-Options", "nosniff"),
      RawHeader("Referrer-Policy", "no-referrer"),
      RawHeader("X-Frame-Options", "DENY"),
      RawHeader("Cross-Origin-Opener-Policy", "same-origin"),
    )
    // HSTS only when the deployment says it runs behind TLS.
    if config.secureCookie then RawHeader("Strict-Transport-Security", "max-age=15552000") :: common
    else common

  /**
   * Cross-site request forgery defense for state-changing requests.
   *
   * Browsers send `Origin` on every POST, PUT, PATCH and DELETE. A present origin
   * must be on the allow-list. When `Origin` is absent the `Referer` origin is used
   * instead. A request with neither header did not come from a browser page
   * (curl, the LiveKit webhook sender) and cannot carry a forged cookie-bearing
   * cross-site request, so it is let through; the session check still applies.
   */
  val unsafeMethodOrigin: Directive0 =
    extractRequest.flatMap { request =>
      if isSafeMethod(request) then pass
      else
        claimedOrigin(request) match
          case None => pass
          case Some(origin) if allowed.contains(origin) => pass
          case Some(_) => complete(RequestGuards.foreignOrigin)
    }

  /**
   * WebSocket upgrades must carry an allowed `Origin`. Browsers always send it on
   * a WebSocket handshake, and a missing or foreign origin is how cross-site
   * WebSocket hijacking looks.
   */
  val webSocketOrigin: Directive0 =
    optionalHeaderValueByName("Origin").flatMap {
      case Some(raw) if allowed.contains(AppConfig.normalizeOrigin(raw)) => pass
      case _ => complete(RequestGuards.foreignOrigin)
    }

  /** Headers on every response. `Cache-Control: no-store` is added on /api only. */
  val securityHeaders: Directive0 =
    respondWithDefaultHeaders(baseHeaders) &
      extractUri.flatMap { uri =>
        if uri.path.startsWith(org.apache.pekko.http.scaladsl.model.Uri.Path("/api")) then
          respondWithDefaultHeaders(RequestGuards.NoStore)
        else pass
      }

  /**
   * The address rate limits are keyed on. Behind a trusted reverse proxy the last
   * `X-Forwarded-For` hop is the address the proxy saw; earlier hops are
   * client-supplied and could be forged. Without a trusted proxy the header is
   * ignored and the TCP peer address is used. IPv6 addresses are keyed by their
   * /64 prefix (see RateLimitKey).
   */
  val clientAddress: Directive1[String] =
    extractRequest.map { request =>
      val forwarded =
        if !config.trustProxy then None
        else request.headers.find(_.is("x-forwarded-for")).flatMap(lastHop)
      RateLimitKey.of(forwarded.getOrElse(peerAddress(request)))
    }

  /** Uniform `{"error","message"}` bodies for Pekko rejections. */
  val rejections: RejectionHandler =
    RejectionHandler.default.mapRejectionResponse { response =>
      response.entity match
        case strict: org.apache.pekko.http.scaladsl.model.HttpEntity.Strict
            if strict.contentType.mediaType.isText =>
          val message = strict.data.utf8String.take(300)
          ApiError.response(response.status, RequestGuards.codeFor(response.status.intValue), message)
            .withHeaders(response.headers)
        case _ => response
    }

  /** Unexpected failures answer 500 with no internal detail; the cause goes to the log. */
  val exceptions: ExceptionHandler =
    ExceptionHandler {
      case _: EntityStreamSizeException =>
        complete(ApiError.response(StatusCodes.ContentTooLarge, "too_large", "Request body is too large."))
      case failure: Exception =>
        extractRequest { request =>
          log.error(failure, "Request {} {} failed.", request.method.value, request.uri.path.toString)
          complete(ApiError.response(StatusCodes.InternalServerError, "internal", "Internal error."))
        }
    }

  private def isSafeMethod(request: HttpRequest): Boolean =
    request.method == HttpMethods.GET || request.method == HttpMethods.HEAD || request.method == HttpMethods.OPTIONS

  private def claimedOrigin(request: HttpRequest): Option[String] =
    request.headers.find(_.is("origin")).map(header => AppConfig.normalizeOrigin(header.value)) match
      case Some(origin) => Some(origin)
      case None => request.headers.find(_.is("referer")).map(header => refererOrigin(header.value))

  // A Referer that does not parse as an absolute URL yields a value no allow-list contains.
  private def refererOrigin(raw: String): String =
    Try(URI.create(raw.trim)).toOption.filter(uri => uri.getScheme != null && uri.getHost != null) match
      case Some(uri) =>
        val port = if uri.getPort == -1 then "" else ":" + uri.getPort
        AppConfig.normalizeOrigin(uri.getScheme + "://" + uri.getHost + port)
      case None => "invalid-referer"

  private def lastHop(header: HttpHeader): Option[String] =
    header.value.split(',').map(_.trim).filter(_.nonEmpty).lastOption

  private def peerAddress(request: HttpRequest): String =
    request.attribute(AttributeKeys.remoteAddress).flatMap(_.toOption).map(_.getHostAddress).getOrElse("unknown")

object RequestGuards:
  private val NoStore: HttpHeader = RawHeader("Cache-Control", "no-store")

  private val foreignOrigin =
    ApiError.response(StatusCodes.Forbidden, "origin", "Request origin is not allowed.")

  private def codeFor(status: Int): String =
    status match
      case 400 => "invalid"
      case 401 => "unauthenticated"
      case 403 => "denied"
      case 404 => "not_found"
      case 405 => "method_not_allowed"
      case 413 => "too_large"
      case 415 => "unsupported_type"
      case _ => "rejected"
