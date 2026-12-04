package com.worxbend.vesper.file

import java.nio.file.Path
import java.nio.file.StandardCopyOption

final class FileDisk(directory: Path):
  def stagingPath(fileId: FileId): Path =
    java.nio.file.Files.createDirectories(directory)
    child(fileId.text + PartSuffix)

  def stagedSize(fileId: FileId): Long =
    java.nio.file.Files.size(child(fileId.text + PartSuffix))

  def prefix(fileId: FileId): Array[Byte] =
    val input = java.nio.file.Files.newInputStream(child(fileId.text + PartSuffix))
    try input.readNBytes(PrefixBytes)
    finally input.close()

  def publish(fileId: FileId): Unit =
    java.nio.file.Files.move(
      child(fileId.text + PartSuffix),
      child(fileId.text),
      StandardCopyOption.ATOMIC_MOVE,
    )

  def discard(fileId: FileId): Unit =
    deleteIfPresent(fileId.text + PartSuffix)
    deleteIfPresent(fileId.text)

  /**
   * Deletes staged uploads left behind when the process stopped mid-upload. Call it
   * once at startup, before any upload can be in flight.
   */
  def sweepStaged(): Unit =
    if java.nio.file.Files.isDirectory(directory) then
      val listing = java.nio.file.Files.newDirectoryStream(directory, "*" + PartSuffix)
      try listing.forEach(path => java.nio.file.Files.deleteIfExists(path))
      finally listing.close()

  def published(fileId: FileId): Option[Path] =
    val path = child(fileId.text)
    if java.nio.file.Files.isRegularFile(path) then Some(path) else None

  private def deleteIfPresent(name: String): Unit =
    java.nio.file.Files.deleteIfExists(child(name))

  private def child(name: String): Path =
    val root = directory.toAbsolutePath.normalize
    val target = root.resolve(name).normalize
    if target.getParent != root then escaped() else target

  private def escaped(): Nothing =
    throw IllegalStateException("File name left the files directory.")

  private val PartSuffix: String = ".part"
  private val PrefixBytes: Int = 512

object FileDisk:
  def directory(database: Path): Path =
    database.toAbsolutePath.normalize.getParent.resolve(DirectoryName)

  private val DirectoryName: String = "files"
