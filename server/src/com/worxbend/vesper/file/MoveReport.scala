package com.worxbend.vesper.file

/** Counts from one move run. `unchanged` is rows that were already in object storage. */
final case class MoveReport(moved: Int, unchanged: Int, failed: Vector[MoveFailure])

object MoveReport:
  def text(report: MoveReport): String =
    val head = counts(report)
    if report.failed.isEmpty then head else head + "\n" + report.failed.map(line).mkString("\n")

  private def counts(report: MoveReport): String =
    "moved " + report.moved + "\nunchanged " + report.unchanged + "\nfailed " + report.failed.length

  private def line(failure: MoveFailure): String =
    failure.fileId + " " + failure.reason
