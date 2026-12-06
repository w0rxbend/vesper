package com.worxbend.vesper.file

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.HexFormat

import scala.annotation.tailrec

/** SHA-256 of a file or a stream, read in chunks so a large object is not held in memory. */
private[file] object Digests:
  def sha256(path: Path): String =
    val input = Files.newInputStream(path)
    try sha256(input)
    finally input.close()

  def sha256(input: InputStream): String =
    val digest = MessageDigest.getInstance("SHA-256")
    consume(digest, input, new Array[Byte](BufferBytes))
    HexFormat.of().formatHex(digest.digest())

  @tailrec
  private def consume(digest: MessageDigest, input: InputStream, buffer: Array[Byte]): Unit =
    val read = input.read(buffer)
    if read < 0 then ()
    else
      digest.update(buffer, 0, read)
      consume(digest, input, buffer)

  private val BufferBytes: Int = 8192
