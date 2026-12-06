package com.worxbend.vesper.file

class DownloadHeadersTests extends munit.FunSuite:
  test("previewable images, audio, and video are inline"):
    val inline = Vector(
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "video/mp4",
      "video/webm",
      "audio/mpeg",
      "audio/ogg",
      "audio/mp4",
      "Video/MP4; codecs=avc1",
    )
    inline.foreach(assertInline)

  test("html-looking and unknown types are attachments"):
    val attached = Vector(
      "text/html",
      "application/xhtml+xml",
      "image/svg+xml",
      "application/octet-stream",
      "application/pdf",
    )
    attached.foreach(assertAttachment)

  private def assertInline(mediaType: String): Unit =
    val canonical = mediaType.takeWhile(_ != ';').trim.toLowerCase
    assertEquals(DownloadHeaders.kind(mediaType), "inline")
    assertEquals(DownloadHeaders.servedType(mediaType), canonical)

  private def assertAttachment(mediaType: String): Unit =
    assertEquals(DownloadHeaders.kind(mediaType), "attachment")
    assertEquals(DownloadHeaders.servedType(mediaType), "application/octet-stream")
