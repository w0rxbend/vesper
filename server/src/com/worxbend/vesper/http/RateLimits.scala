package com.worxbend.vesper.http

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes

import com.worxbend.vesper.ApiError

/**
 * Per-account budgets for the write and search paths that any signed-in account
 * could otherwise run without bound. Keys are account ids.
 */
final class RateLimits:
  /** Message posts: a burst of 60, refilled at one per second. */
  val posts: TokenBucket = new TokenBucket(60L, RateLimits.MinuteMillis)

  /** Uploaded bytes: 1 GiB, refilled over a day, so one account cannot fill the disk. */
  val uploadBytes: TokenBucket = new TokenBucket(1024L * 1024L * 1024L, RateLimits.DayMillis)

  /** Account searches: a burst of 30, refilled over a minute. */
  val searches: TokenBucket = new TokenBucket(30L, RateLimits.MinuteMillis)

  /** Avatar uploads: a burst of 10, refilled over an hour. */
  val avatarUploads: TokenBucket = new TokenBucket(10L, RateLimits.HourMillis)

  /** Settings writes: a burst of 30, refilled over a minute. The client debounces; this stops a runaway loop. */
  val settingsWrites: TokenBucket = new TokenBucket(30L, RateLimits.MinuteMillis)

  def purge(nowMillis: Long): Unit =
    posts.purge(nowMillis)
    uploadBytes.purge(nowMillis)
    searches.purge(nowMillis)
    avatarUploads.purge(nowMillis)
    settingsWrites.purge(nowMillis)

object RateLimits:
  private val MinuteMillis: Long = 60L * 1000L
  private val HourMillis: Long = 60L * MinuteMillis
  private val DayMillis: Long = 24L * HourMillis

  val limited: HttpResponse =
    ApiError.response(StatusCodes.TooManyRequests, "limited", "Too many requests. Try again later.")
