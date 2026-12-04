package com.worxbend.vesper.file

import java.util.Locale

object FileName:
  val Fallback: String = "File"

  def downloadName(raw: String): String =
    val cleaned = leaf(raw)
    if cleaned.isEmpty || cleaned == "." || cleaned == ".." then Fallback
    else bound(cleaned)

  def isBlocked(raw: String): Boolean =
    extensions(leaf(raw)).exists(Blocked.contains)

  private val NameLimit: Int = 255

  // Web documents (HTML, XHTML, SVG) and programs a desktop would run on a double
  // click (docs/adr/0003). Keep in step with BLOCKED_EXTENSIONS in web/src/lib/files.ts.
  private val Blocked: Set[String] = Set(
    "html", "htm", "xhtml", "xht", "svg", "svgz", "js", "mjs",
    "exe", "dll", "bat", "cmd", "com", "msi", "msix", "scr", "hta", "lnk",
    "ps1", "vbs", "sh", "jar", "apk", "dmg", "appimage",
  )

  private def leaf(raw: String): String =
    val name = raw.replace('\\', '/').split('/').lastOption.getOrElse("")
    name.filter(isKept).trim

  private def isKept(ch: Char): Boolean =
    ch >= ' ' && ch != '"' && ch != ';' && ch != 127.toChar

  private def bound(name: String): String =
    if name.length <= NameLimit then name else name.take(NameLimit)

  private def extensions(name: String): Vector[String] =
    name.split('.').toVector.drop(1).map(_.toLowerCase(Locale.ROOT)).filter(_.nonEmpty)
