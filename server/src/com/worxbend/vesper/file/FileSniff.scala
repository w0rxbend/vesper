package com.worxbend.vesper.file

import java.nio.charset.StandardCharsets
import java.util.Locale

object FileSniff:
  val Png: String = "image/png"
  val Jpeg: String = "image/jpeg"
  val Gif: String = "image/gif"
  val Webp: String = "image/webp"
  val OctetStream: String = "application/octet-stream"

  def mediaType(leading: Array[Byte]): Either[FileRefusal, String] =
    if isPng(leading) then Right(Png)
    else if isJpeg(leading) then Right(Jpeg)
    else if isGif(leading) then Right(Gif)
    else if isWebp(leading) then Right(Webp)
    else textType(decoded(leading))

  def isPreview(mediaType: String): Boolean =
    mediaType == Png || mediaType == Jpeg || mediaType == Gif || mediaType == Webp

  private val Utf8Bom: Array[Byte] = Array(0xef.toByte, 0xbb.toByte, 0xbf.toByte)
  private val PngMagic: Array[Byte] =
    Array(0x89.toByte, 0x50.toByte, 0x4e.toByte, 0x47.toByte, 0x0d.toByte, 0x0a.toByte, 0x1a.toByte, 0x0a.toByte)
  private val JpegMagic: Array[Byte] = Array(0xff.toByte, 0xd8.toByte, 0xff.toByte)
  private val Gif87: Array[Byte] = Array(0x47.toByte, 0x49.toByte, 0x46.toByte, 0x38.toByte, 0x37.toByte, 0x61.toByte)
  private val Gif89: Array[Byte] = Array(0x47.toByte, 0x49.toByte, 0x46.toByte, 0x38.toByte, 0x39.toByte, 0x61.toByte)
  private val Riff: Array[Byte] = Array(0x52.toByte, 0x49.toByte, 0x46.toByte, 0x46.toByte)
  private val WebpMagic: Array[Byte] = Array(0x57.toByte, 0x45.toByte, 0x42.toByte, 0x50.toByte)
  private val WebpOffset: Int = 8
  private val HtmlMarks: Vector[String] =
    Vector("<!doctype", "<html", "<head", "<body", "<script", "<iframe", "<meta", "<title")
  private val JsStarts: Vector[String] = Vector(
    "function ",
    "function(",
    "(function",
    "!function",
    "import ",
    "export ",
    "'use strict'",
    "\"use strict\"",
    "#!/usr/bin/env node",
    "#!/usr/bin/node",
  )

  private def textType(text: String): Either[FileRefusal, String] =
    if isSvg(text) || isHtml(text) || isJavaScript(text) then Left(FileRefusal.Unsupported)
    else Right(OctetStream)

  private def isPng(leading: Array[Byte]): Boolean =
    region(leading, 0, PngMagic)

  private def isJpeg(leading: Array[Byte]): Boolean =
    region(leading, 0, JpegMagic)

  private def isGif(leading: Array[Byte]): Boolean =
    region(leading, 0, Gif87) || region(leading, 0, Gif89)

  private def isWebp(leading: Array[Byte]): Boolean =
    region(leading, 0, Riff) && region(leading, WebpOffset, WebpMagic)

  private def isSvg(text: String): Boolean =
    text.contains("<svg")

  private def isHtml(text: String): Boolean =
    HtmlMarks.exists(text.contains)

  private def isJavaScript(text: String): Boolean =
    JsStarts.exists(text.startsWith)

  private def decoded(leading: Array[Byte]): String =
    val start = if region(leading, 0, Utf8Bom) then Utf8Bom.length else 0
    new String(leading, start, leading.length - start, StandardCharsets.UTF_8).trim.toLowerCase(Locale.ROOT)

  private def region(leading: Array[Byte], offset: Int, magic: Array[Byte]): Boolean =
    leading.length >= offset + magic.length &&
      java.util.Arrays.equals(leading, offset, offset + magic.length, magic, 0, magic.length)
