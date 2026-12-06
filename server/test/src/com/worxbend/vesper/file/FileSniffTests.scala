package com.worxbend.vesper.file

import java.nio.charset.StandardCharsets

class FileSniffTests extends munit.FunSuite:
  test("an isom mp4 is video/mp4"):
    assertEquals(FileSniff.mediaType(ftyp("isom")), Right("video/mp4"))

  test("a major m4a brand is audio/mp4"):
    assertEquals(FileSniff.mediaType(ftyp("M4A ")), Right("audio/mp4"))

  test("an isom file that also lists m4a is audio/mp4"):
    assertEquals(FileSniff.mediaType(ftyp("isom", "M4A ")), Right("audio/mp4"))

  test("a webm header is video/webm"):
    val header = Array[Byte](0x1a.toByte, 0x45.toByte, 0xdf.toByte, 0xa3.toByte) ++
      "webm".getBytes(StandardCharsets.US_ASCII)
    assertEquals(FileSniff.mediaType(header), Right("video/webm"))

  test("matroska without a webm doctype stays an octet-stream"):
    val header = Array[Byte](0x1a.toByte, 0x45.toByte, 0xdf.toByte, 0xa3.toByte) ++
      "matroska".getBytes(StandardCharsets.US_ASCII)
    assertEquals(FileSniff.mediaType(header), Right(FileSniff.OctetStream))

  test("an ogg page is audio/ogg"):
    assertEquals(FileSniff.mediaType("OggS".getBytes(StandardCharsets.US_ASCII)), Right("audio/ogg"))

  test("an id3 tag is audio/mpeg"):
    assertEquals(FileSniff.mediaType("ID3".getBytes(StandardCharsets.US_ASCII)), Right("audio/mpeg"))

  test("an mpeg audio frame is audio/mpeg"):
    assertEquals(FileSniff.mediaType(Array[Byte](0xff.toByte, 0xfb.toByte, 0x90.toByte)), Right("audio/mpeg"))

  test("html is still refused"):
    val html = "<!doctype html><html></html>".getBytes(StandardCharsets.UTF_8)
    assertEquals(FileSniff.mediaType(html), Left(FileRefusal.Unsupported))

  /** size, ftyp, major brand, minor version, then compatible brands. */
  private def ftyp(brand: String, compatible: String*): Array[Byte] =
    val extra = compatible.mkString.getBytes(StandardCharsets.US_ASCII)
    val size = 16 + extra.length
    Array[Byte](
      ((size >> 24) & 0xff).toByte,
      ((size >> 16) & 0xff).toByte,
      ((size >> 8) & 0xff).toByte,
      (size & 0xff).toByte,
      'f',
      't',
      'y',
      'p',
    ) ++ brand.getBytes(StandardCharsets.US_ASCII) ++ Array[Byte](0, 0, 0, 0) ++ extra
