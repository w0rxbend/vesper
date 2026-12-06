package com.worxbend.vesper.file

/** How a file is split so an S3 multipart upload stays under 10,000 parts. */
object PartPlan:
  /** S3 rejects every part but the last under 5 MiB. 8 MiB stays above that floor. */
  val MinPartBytes: Long = 8L * 1024L * 1024L

  /** Headroom under the 10,000 part cap, including the final short part. */
  val PartSlots: Long = 9000L

  /** A proxied part is one Pekko request. Larger parts stay on the direct path. */
  val ProxyPartMaxBytes: Long = 64L * 1024L * 1024L

  /** S3-compatible services reject an object above 5 TiB. */
  val MaxObjectBytes: Long = 5L * 1024L * 1024L * 1024L * 1024L

  val SniffBytes: Int = 4096
  val MaxSignedParts: Int = 16
  val PresignSeconds: Long = 300L

  def partSizeBytes(objectBytes: Long): Long =
    math.max(MinPartBytes, ceilDiv(objectBytes, PartSlots))

  def partCount(objectBytes: Long): Int =
    val count = ceilDiv(objectBytes, partSizeBytes(objectBytes))
    if count == 0L then 1 else count.toInt

  def partBytes(objectBytes: Long, partNumber: Int): Long =
    val size = partSizeBytes(objectBytes)
    val count = partCount(objectBytes).toLong
    if partNumber.toLong == count then objectBytes - size * (count - 1L) else size

  def inRange(objectBytes: Long, partNumber: Int): Boolean =
    partNumber >= 1 && partNumber <= partCount(objectBytes)

  def matches(objectBytes: Long, parts: Vector[StoredPart]): Boolean =
    val sorted = parts.sortBy(_.number)
    sorted.length == partCount(objectBytes) && sorted.zipWithIndex.forall(fits(objectBytes))

  private def fits(objectBytes: Long)(indexed: (StoredPart, Int)): Boolean =
    val (part, index) = indexed
    part.number == index + 1 && part.byteCount == partBytes(objectBytes, part.number)

  private def ceilDiv(numerator: Long, denominator: Long): Long =
    if numerator <= 0L then 0L
    else
      val quotient = numerator / denominator
      if numerator % denominator == 0L then quotient else quotient + 1L
