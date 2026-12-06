package com.worxbend.vesper.http

/** Daily uploaded-byte budget. A capacity of zero does not cap. */
final class UploadBudget(capacityBytes: Long):
  private val bucket = new TokenBucket(if capacityBytes == 0L then 1L else capacityBytes, UploadBudget.DayMillis)

  def take(accountId: String, byteCount: Long, nowMillis: Long): Boolean =
    capacityBytes == 0L || byteCount == 0L || bucket.tryTake(accountId, byteCount, nowMillis)

  def purge(nowMillis: Long): Unit =
    bucket.purge(nowMillis)

object UploadBudget:
  private val DayMillis: Long = 24L * 60L * 60L * 1000L
