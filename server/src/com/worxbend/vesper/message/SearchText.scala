package com.worxbend.vesper.message

import java.util.Locale
import scala.annotation.tailrec
import scala.collection.mutable.StringBuilder
import scala.util.matching.Regex

/** Plain text indexed for search. Markdown markers are dropped; a link keeps its label and its host. */
object SearchText:
  def from(markdown: String): String =
    collapse(render(normalize(markdown)))

  /** U+0002 and U+0003 are snippet markers, so they must not be stored or indexed. */
  def dropMarkers(raw: String): String =
    raw.filter(isKept)

  private val SnippetStart: Char = '\u0002'
  private val SnippetEnd: Char = '\u0003'
  private val MaxHrefChars: Int = 2048
  private val MaxDepth: Int = 6
  private val HttpsPrefix: String = "https://"
  private val HttpPrefix: String = "http://"
  private val MailtoPrefix: String = "mailto:"
  private val Whitespace: Regex = "\\s+".r
  private val Bullet: Regex = """^\s*[-*+]\s+(.*)$""".r
  private val Numbered: Regex = """^\s*\d{1,3}[.)]\s+(.*)$""".r
  private val Escapable: Set[Char] = Set('\\', '`', '*', '_', '~', '[', ']', '(', ')', '#', '-')
  private val TrailingPunctuation: Set[Char] = Set('.', ',', ';', ':', '!', '?', '\'', '"', ')', ']')

  private def isKept(ch: Char): Boolean =
    ch != SnippetStart && ch != SnippetEnd

  private def normalize(markdown: String): String =
    dropMarkers(markdown).replace("\r\n", "\n").replace("\r", "\n")

  private def collapse(raw: String): String =
    Whitespace.replaceAllIn(raw, " ").trim

  private def render(source: String): String =
    renderLines(source.split('\n').toVector, 0, new StringBuilder).toString

  @tailrec
  private def renderLines(lines: Vector[String], index: Int, out: StringBuilder): StringBuilder =
    if index >= lines.length then out
    else if lines(index).trim.isEmpty then renderLines(lines, index + 1, out)
    else if isFence(lines(index)) then renderLines(lines, writeFence(lines, index, out), out)
    else
      listPattern(lines(index)) match
        case Some(pattern) => renderLines(lines, writeItems(lines, index, pattern, out), out)
        case None => renderLines(lines, writeParagraph(lines, index, out), out)

  private def isFence(line: String): Boolean =
    line.dropWhile(_.isWhitespace).startsWith("```")

  private def writeFence(lines: Vector[String], start: Int, out: StringBuilder): Int =
    val close = fenceEnd(lines, start + 1)
    separate(out)
    out.append(lines.slice(start + 1, close).mkString("\n"))
    close + 1

  @tailrec
  private def fenceEnd(lines: Vector[String], index: Int): Int =
    if index >= lines.length || isFence(lines(index)) then index
    else fenceEnd(lines, index + 1)

  private def listPattern(line: String): Option[Regex] =
    if Numbered.matches(line) then Some(Numbered)
    else if Bullet.matches(line) then Some(Bullet)
    else None

  @tailrec
  private def writeItems(lines: Vector[String], index: Int, pattern: Regex, out: StringBuilder): Int =
    if index >= lines.length then index
    else
      itemBody(lines(index), pattern) match
        case None => index
        case Some(item) =>
          separate(out)
          new InlineScan(item, 0, out).run(0)
          writeItems(lines, index + 1, pattern, out)

  private def itemBody(line: String, pattern: Regex): Option[String] =
    pattern.findFirstMatchIn(line).map(found => Option(found.group(1)).getOrElse(""))

  @tailrec
  private def writeParagraph(lines: Vector[String], index: Int, out: StringBuilder): Int =
    if isParagraphBreak(lines, index) then index
    else
      separate(out)
      new InlineScan(lines(index), 0, out).run(0)
      writeParagraph(lines, index + 1, out)

  private def isParagraphBreak(lines: Vector[String], index: Int): Boolean =
    index >= lines.length || lines(index).trim.isEmpty || isFence(lines(index)) || listPattern(lines(index)).isDefined

  private def separate(out: StringBuilder): Unit =
    if out.length > 0 then out.append(' ')

  private def hostOf(raw: String): Option[String] =
    val candidate = raw.trim.toLowerCase(Locale.ROOT)
    if candidate.isEmpty || candidate.length > MaxHrefChars then None
    else hostAfterScheme(candidate)

  private def hostAfterScheme(candidate: String): Option[String] =
    if candidate.startsWith(HttpsPrefix) then httpHost(candidate.drop(HttpsPrefix.length))
    else if candidate.startsWith(HttpPrefix) then httpHost(candidate.drop(HttpPrefix.length))
    else if candidate.startsWith(MailtoPrefix) then mailHost(candidate.drop(MailtoPrefix.length))
    else None

  private def httpHost(rest: String): Option[String] =
    val authority = rest.takeWhile(isAuthority)
    val host = stripPort(authority.drop(authority.lastIndexOf('@') + 1))
    if host.isEmpty then None else Some(host)

  private def isAuthority(ch: Char): Boolean =
    ch != '/' && ch != '?' && ch != '#' && !ch.isWhitespace

  private def stripPort(hostport: String): String =
    if hostport.startsWith("[") then ipv6Host(hostport) else withoutPort(hostport)

  private def ipv6Host(hostport: String): String =
    val close = hostport.indexOf(']')
    if close <= 1 then "" else hostport.substring(1, close)

  private def withoutPort(hostport: String): String =
    val colon = hostport.lastIndexOf(':')
    if colon > 0 && hostport.substring(colon + 1).forall(_.isDigit) then hostport.take(colon)
    else hostport

  private def mailHost(rest: String): Option[String] =
    val address = rest.takeWhile(ch => ch != '?' && !ch.isWhitespace)
    val at = address.lastIndexOf('@')
    if at <= 0 || at == address.length - 1 then None else Some(address.substring(at + 1))

  private def autolinkRaw(slice: String): String =
    if !startsUrl(slice) then "" else stripTrailing(slice.takeWhile(isUrlChar))

  private def startsUrl(slice: String): Boolean =
    val lower = slice.toLowerCase(Locale.ROOT)
    lower.startsWith(HttpsPrefix) || lower.startsWith(HttpPrefix) || lower.startsWith(MailtoPrefix)

  private def isUrlChar(ch: Char): Boolean =
    !ch.isWhitespace && ch != '<' && ch != '>' && ch != '"'

  @tailrec
  private def stripTrailing(raw: String): String =
    if raw.isEmpty || !TrailingPunctuation.contains(raw.charAt(raw.length - 1)) then raw
    else stripTrailing(raw.dropRight(1))

  private def charAt(text: String, index: Int): Option[Char] =
    if index < 0 || index >= text.length then None else Some(text.charAt(index))

  private def isSpace(ch: Option[Char]): Boolean =
    ch.forall(_.isWhitespace)

  private def isWordChar(ch: Option[Char]): Boolean =
    ch.exists(c => c == '_' || c.isLetter || c.isDigit)

  private def isWordDelimiter(delimiter: String): Boolean =
    delimiter.startsWith("_")

  private final class LinkBounds(val labelEnd: Int, val hrefEnd: Int)

  private final class InlineScan(text: String, depth: Int, out: StringBuilder):
    @tailrec
    def run(index: Int): Unit =
      if index >= text.length then ()
      else if depth >= MaxDepth then out.append(text.substring(index))
      else
        val next = takeToken(index)
        if next > index then run(next)
        else
          out.append(text.charAt(index))
          run(index + 1)

    private def takeToken(index: Int): Int =
      text.charAt(index) match
        case '\\' => takeEscape(index)
        case '`' => takeCode(index)
        case '*' => takeEither(index, "**", "*")
        case '_' => takeEither(index, "__", "_")
        case '~' => takeWrapped(index, "~~")
        case '[' => takeLink(index)
        case 'h' | 'H' | 'm' | 'M' => takeAutolink(index)
        case _ => index

    private def takeEither(index: Int, longer: String, shorter: String): Int =
      val taken = takeWrapped(index, longer)
      if taken > index then taken else takeWrapped(index, shorter)

    private def takeEscape(index: Int): Int =
      charAt(text, index + 1) match
        case Some(ch) if Escapable.contains(ch) =>
          out.append(ch)
          index + 2
        case _ => index

    private def takeCode(index: Int): Int =
      val close = text.indexOf('`', index + 1)
      if close <= index + 1 then index
      else
        out.append(text.substring(index + 1, close))
        close + 1

    private def takeWrapped(index: Int, delimiter: String): Int =
      if !text.startsWith(delimiter, index) || rejectsOpen(index, delimiter) then index
      else closeWrapped(index, delimiter)

    private def rejectsOpen(index: Int, delimiter: String): Boolean =
      (isWordDelimiter(delimiter) && isWordChar(charAt(text, index - 1))) ||
        isSpace(charAt(text, index + delimiter.length))

    private def closeWrapped(index: Int, delimiter: String): Int =
      val contentStart = index + delimiter.length
      val close = findWrapCloser(delimiter, contentStart + 1)
      if close < 0 then index
      else
        new InlineScan(text.substring(contentStart, close), depth + 1, out).run(0)
        close + delimiter.length

    @tailrec
    private def findWrapCloser(delimiter: String, from: Int): Int =
      val at = text.indexOf(delimiter, from)
      if at < 0 then -1
      else if isValidCloser(delimiter, at) then at
      else findWrapCloser(delimiter, at + 1)

    private def isValidCloser(delimiter: String, at: Int): Boolean =
      !isSpace(charAt(text, at - 1)) &&
        !(isWordDelimiter(delimiter) && isWordChar(charAt(text, at + delimiter.length)))

    private def takeLink(index: Int): Int =
      linkBounds(index) match
        case None => index
        case Some(bounds) => appendLink(index, bounds)

    private def linkBounds(index: Int): Option[LinkBounds] =
      val labelEnd = text.indexOf("](", index + 1)
      if labelEnd < 0 then None
      else
        val hrefEnd = text.indexOf(')', labelEnd + 2)
        if hrefEnd < 0 then None else Some(new LinkBounds(labelEnd, hrefEnd))

    private def appendLink(index: Int, bounds: LinkBounds): Int =
      val label = text.substring(index + 1, bounds.labelEnd)
      hostOf(text.substring(bounds.labelEnd + 2, bounds.hrefEnd)) match
        case Some(host) if label.nonEmpty =>
          new InlineScan(label, depth + 1, out).run(0)
          appendHost(host)
          bounds.hrefEnd + 1
        case _ => index

    private def takeAutolink(index: Int): Int =
      if !canStartAutolink(index) then index
      else
        val raw = autolinkRaw(window(index))
        hostOf(raw) match
          case Some(host) if raw.nonEmpty =>
            appendHost(host)
            index + raw.length
          case _ => index

    private def window(index: Int): String =
      text.substring(index, math.min(text.length, index + MaxHrefChars))

    private def canStartAutolink(index: Int): Boolean =
      charAt(text, index - 1).forall(previous => previous.isWhitespace || previous == '(')

    private def appendHost(host: String): Unit =
      if out.length > 0 && !isBoundary(out.charAt(out.length - 1)) then out.append(' ')
      out.append(host)

    private def isBoundary(ch: Char): Boolean =
      ch.isWhitespace || ch == '('
