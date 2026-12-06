package com.worxbend.vesper.file

import java.nio.charset.StandardCharsets
import java.util.Locale

import scala.annotation.tailrec

object FileSniff:
  val Png: String = "image/png"
  val Jpeg: String = "image/jpeg"
  val Gif: String = "image/gif"
  val Webp: String = "image/webp"
  val VideoMp4: String = "video/mp4"
  val VideoWebm: String = "video/webm"
  val AudioMpeg: String = "audio/mpeg"
  val AudioOgg: String = "audio/ogg"
  val AudioMp4: String = "audio/mp4"
  val OctetStream: String = "application/octet-stream"

  def mediaType(leading: Array[Byte]): Either[FileRefusal, String] =
    knownBinary(leading) match
      case Some(found) => Right(found)
      case None => textType(decoded(leading))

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
  private val Ebml: Array[Byte] = Array(0x1a.toByte, 0x45.toByte, 0xdf.toByte, 0xa3.toByte)
  private val WebmMark: Array[Byte] = "webm".getBytes(StandardCharsets.US_ASCII)
  private val WebmScan: Int = 256
  private val OggS: Array[Byte] = "OggS".getBytes(StandardCharsets.US_ASCII)
  private val Id3: Array[Byte] = "ID3".getBytes(StandardCharsets.US_ASCII)
  private val Ftyp: Array[Byte] = "ftyp".getBytes(StandardCharsets.US_ASCII)
  private val FtypOffset: Int = 4
  private val BrandOffset: Int = 8
  private val CompatibleOffset: Int = 16
  private val BrandLength: Int = 4
  private val MinFtyp: Int = 16
  private val M4aBrand: String = "M4A "
  private val VideoBrands: Set[String] =
    Set("isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "dash", "mp71")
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

  private def knownBinary(leading: Array[Byte]): Option[String] =
    if isPng(leading) then Some(Png)
    else if isJpeg(leading) then Some(Jpeg)
    else if isGif(leading) then Some(Gif)
    else if isWebp(leading) then Some(Webp)
    else playedBinary(leading)

  private def playedBinary(leading: Array[Byte]): Option[String] =
    if isWebm(leading) then Some(VideoWebm)
    else if isOgg(leading) then Some(AudioOgg)
    else if isMp3(leading) then Some(AudioMpeg)
    else mp4Type(leading)

  private def isWebm(leading: Array[Byte]): Boolean =
    region(leading, 0, Ebml) && hasMark(leading, WebmMark)

  private def isOgg(leading: Array[Byte]): Boolean =
    region(leading, 0, OggS)

  private def isMp3(leading: Array[Byte]): Boolean =
    region(leading, 0, Id3) || mpegFrame(leading)

  private def mpegFrame(leading: Array[Byte]): Boolean =
    leading.length >= 2 && (leading(0) & 0xff) == 0xff && mpegHeader(leading(1) & 0xff)

  private def mpegHeader(second: Int): Boolean =
    (second & 0xe0) == 0xe0 && ((second >> 3) & 3) != 1 && ((second >> 1) & 3) != 0

  private def mp4Type(leading: Array[Byte]): Option[String] =
    if !region(leading, FtypOffset, Ftyp) || leading.length < BrandOffset + BrandLength then None
    else typedBrands(ftypBrands(leading))

  // An m4a container lists isom together with M4A. Only the M4A brand means audio.
  private def typedBrands(brands: Set[String]): Option[String] =
    if brands.contains(M4aBrand) then Some(AudioMp4)
    else if brands.exists(VideoBrands.contains) then Some(VideoMp4)
    else None

  private def ftypBrands(leading: Array[Byte]): Set[String] =
    readBrands(leading, CompatibleOffset, boxEnd(leading), Set(brandAt(leading, BrandOffset)))

  @tailrec
  private def readBrands(leading: Array[Byte], offset: Int, end: Int, found: Set[String]): Set[String] =
    if offset + BrandLength > end then found
    else readBrands(leading, offset + BrandLength, end, found + brandAt(leading, offset))

  private def brandAt(leading: Array[Byte], offset: Int): String =
    new String(leading, offset, BrandLength, StandardCharsets.ISO_8859_1)

  private def boxEnd(leading: Array[Byte]): Int =
    val declared = boxSize(leading)
    if declared >= MinFtyp && declared <= leading.length then declared else leading.length

  private def boxSize(leading: Array[Byte]): Int =
    if leading.length < 4 then 0
    else ((leading(0) & 0xff) << 24) | ((leading(1) & 0xff) << 16) |
      ((leading(2) & 0xff) << 8) | (leading(3) & 0xff)

  private def hasMark(leading: Array[Byte], mark: Array[Byte]): Boolean =
    findMark(leading, mark, 0, math.min(leading.length, WebmScan))

  @tailrec
  private def findMark(leading: Array[Byte], mark: Array[Byte], offset: Int, end: Int): Boolean =
    if offset + mark.length > end then false
    else region(leading, offset, mark) || findMark(leading, mark, offset + 1, end)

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
