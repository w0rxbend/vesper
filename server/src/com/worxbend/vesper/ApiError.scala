package com.worxbend.vesper

import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCode
import upickle.default.ReadWriter
import upickle.default.write

object ApiError:
  def response(status: StatusCode, code: String, message: String): HttpResponse =
    HttpResponse(
      status,
      entity = HttpEntity(ContentTypes.`application/json`, body(code, message)),
    )

  private def body(code: String, message: String): String =
    write(ErrorJson(code, message))

  private final case class ErrorJson(error: String, message: String) derives ReadWriter
