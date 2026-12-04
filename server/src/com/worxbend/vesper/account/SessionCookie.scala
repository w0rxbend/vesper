package com.worxbend.vesper.account

import org.apache.pekko.http.scaladsl.model.headers.HttpCookie
import org.apache.pekko.http.scaladsl.model.headers.SameSite

/**
 * The session cookie. Behind TLS (`secure = true`) it carries `Secure` and the
 * `__Host-` name prefix, which makes the browser refuse it unless it was set over
 * HTTPS, for path `/`, without a `Domain` attribute. Plain-HTTP local development
 * keeps the unprefixed name because browsers drop `Secure` cookies on http://.
 */
final class SessionCookie(secure: Boolean):
  val name: String = if secure then SessionCookie.SecureName else SessionCookie.LocalName

  def issued(rawToken: String): HttpCookie =
    base(rawToken).withMaxAge(Sessions.LifetimeSeconds)

  def expired: HttpCookie =
    base("").withMaxAge(0L)

  private def base(rawToken: String): HttpCookie =
    HttpCookie(name, rawToken)
      .withPath("/")
      .withHttpOnly(true)
      .withSecure(secure)
      .withSameSite(SameSite.Lax)

object SessionCookie:
  val LocalName: String = "vesper_session"
  val SecureName: String = "__Host-vesper_session"
