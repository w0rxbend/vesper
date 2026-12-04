package com.worxbend.vesper.http

import java.util.concurrent.ConcurrentHashMap

/**
 * A per-key token bucket. Each key starts full at `capacity` tokens and refills
 * at a steady rate, from empty back to full over `refillMillis`. A request costs
 * some number of tokens (one per message post, its byte count for an upload).
 *
 * Each key holds two numbers, so memory per key stays constant however many
 * requests arrive. Counters live in memory, which is correct for the single
 * server process this app runs as.
 */
final class TokenBucket(capacity: Long, refillMillis: Long):
  private val buckets = new ConcurrentHashMap[String, Level]()
  private val refillPerMilli: Double = capacity.toDouble / refillMillis.toDouble

  /** Takes `cost` tokens from the key when it has them and answers whether it did. */
  def tryTake(key: String, cost: Long, nowMillis: Long): Boolean =
    var taken = false
    buckets.compute(
      key,
      (_, previous) =>
        val available = refilled(previous, nowMillis)
        taken = available >= cost.toDouble
        Level(if taken then available - cost.toDouble else available, nowMillis),
    )
    taken

  /** Drops keys that have refilled to capacity; they behave exactly like a new key. */
  def purge(nowMillis: Long): Unit =
    buckets.entrySet().removeIf(entry => refilled(entry.getValue, nowMillis) >= capacity.toDouble)
    ()

  // The map hands the remapping function null for a key it has never seen.
  private def refilled(previous: Level, nowMillis: Long): Double =
    if previous == null then capacity.toDouble
    else
      val elapsed = math.max(0L, nowMillis - previous.atMillis)
      math.min(capacity.toDouble, previous.tokens + elapsed * refillPerMilli)

  private final case class Level(tokens: Double, atMillis: Long)
