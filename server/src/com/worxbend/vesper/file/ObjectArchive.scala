package com.worxbend.vesper.file

import java.nio.file.Path

/** Finished objects the move command can write and check. */
trait ObjectArchive:
  def putFromPath(key: String, path: Path): Unit
  def objectSize(key: String): Long
  def objectSha256(key: String): String
  def deleteObject(key: String): Unit
