package com.worxbend.vesper.file

object FileLimits:
  val MaxFileBytes: Long = 25L * 1024L * 1024L
  val MaxRequestBytes: Long = MaxFileBytes + SlackBytes
  /** Matches FILES_PER_MESSAGE in web/src/lib/files.ts. */
  val FilesPerMessage: Int = 10

  private val SlackBytes: Long = 1024L * 1024L
