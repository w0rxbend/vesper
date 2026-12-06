package com.worxbend.vesper.search

import scala.annotation.tailrec

/** Turns plain words and quoted phrases into an FTS5 MATCH expression. */
object SearchQuery:
  val MinQueryChars: Int = 2
  val MaxQueryChars: Int = 200
  val MaxTerms: Int = 10

  def matchExpression(raw: String): Either[SearchRefusal, String] =
    val trimmed = raw.trim
    if trimmed.length < MinQueryChars || trimmed.length > MaxQueryChars then invalidQuery
    else expressionOf(collect(new Scan(trimmed, 0, false, new StringBuilder, Vector.empty)))

  private def expressionOf(terms: Vector[String]): Either[SearchRefusal, String] =
    if terms.isEmpty || terms.length > MaxTerms then invalidQuery
    else Right(expression(terms))

  private def invalidQuery: Either[SearchRefusal, String] =
    Left(SearchRefusal.Invalid(SearchRefusal.InvalidQuery))

  private def expression(terms: Vector[String]): String =
    val quoted = terms.map(quote)
    if quoted.length == 1 then quoted.head + "*"
    else quoted.dropRight(1).mkString(" ") + " " + quoted.last + "*"

  /** FTS5 phrases escape a quote by doubling it. The prefix star stays outside the quotes. */
  private def quote(term: String): String =
    "\"" + term.replace("\"", "\"\"") + "\""

  @tailrec
  private def collect(scan: Scan): Vector[String] =
    if scan.index >= scan.raw.length then push(scan.terms, scan.current)
    else
      val ch = scan.raw.charAt(scan.index)
      if ch == '"' then collect(toggled(scan))
      else if !scan.inPhrase && ch.isWhitespace then collect(spaced(scan))
      else collect(appended(scan, ch))

  private def toggled(scan: Scan): Scan =
    new Scan(scan.raw, scan.index + 1, !scan.inPhrase, new StringBuilder, push(scan.terms, scan.current))

  private def spaced(scan: Scan): Scan =
    new Scan(scan.raw, skipSpace(scan.raw, scan.index), false, new StringBuilder, push(scan.terms, scan.current))

  private def appended(scan: Scan, ch: Char): Scan =
    scan.current.append(ch)
    new Scan(scan.raw, scan.index + 1, scan.inPhrase, scan.current, scan.terms)

  private def push(terms: Vector[String], current: StringBuilder): Vector[String] =
    val term = collapse(current.toString)
    if term.isEmpty then terms else terms :+ term

  private def collapse(raw: String): String =
    raw.trim.replaceAll("\\s+", " ")

  @tailrec
  private def skipSpace(raw: String, index: Int): Int =
    if index < raw.length && raw.charAt(index).isWhitespace then skipSpace(raw, index + 1)
    else index

  private final class Scan(
    val raw: String,
    val index: Int,
    val inPhrase: Boolean,
    val current: StringBuilder,
    val terms: Vector[String],
  )
