package com.worxbend.vesper.file

import java.nio.charset.StandardCharsets

/**
 * Builds a `Content-Disposition` value that is safe for any stored file name.
 *
 * `filename` carries an ASCII-only fallback with quotes and backslashes replaced,
 * and `filename*` carries the exact UTF-8 name percent-encoded per RFC 5987, so
 * no byte of the user-supplied name is interpreted as header syntax.
 */
object ContentDisposition:
  def value(kind: String, fileName: String): String =
    s"""$kind; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${encoded(fileName)}"""

  private def asciiFallback(fileName: String): String =
    val replaced = fileName.map(ch => if ch >= ' ' && ch < 127.toChar && ch != '"' && ch != '\\' then ch else '_')
    if replaced.isEmpty then FileName.Fallback else replaced

  // RFC 5987 attr-char: ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~"
  private def encoded(fileName: String): String =
    val builder = new StringBuilder
    fileName.getBytes(StandardCharsets.UTF_8).foreach { byte =>
      val unsigned = byte & 0xff
      if isAttrChar(unsigned) then builder.append(unsigned.toChar)
      else builder.append('%').append(f"$unsigned%02X")
    }
    builder.toString

  private def isAttrChar(byte: Int): Boolean =
    (byte >= 'a' && byte <= 'z') || (byte >= 'A' && byte <= 'Z') || (byte >= '0' && byte <= '9') ||
      "!#$&+-.^_`|~".indexOf(byte) >= 0
