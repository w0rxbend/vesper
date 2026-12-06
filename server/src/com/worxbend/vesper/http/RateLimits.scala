package com.worxbend.vesper.http

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes

import com.worxbend.vesper.ApiError

/**
 * Per-account budgets for the write and search paths that any signed-in account
 * could otherwise run without bound. Keys are account ids.
 */
final class RateLimits(uploadBudgetBytes: Long):
  /** Message posts: a burst of 60, refilled at one per second. */
  val posts: TokenBucket = new TokenBucket(60L, RateLimits.MinuteMillis)

  /** Uploaded bytes, refilled over a day. Zero means the deployment sets no daily cap. */
  val uploadBudget: UploadBudget = new UploadBudget(uploadBudgetBytes)

  /** Account searches: a burst of 30, refilled over a minute. */
  val searches: TokenBucket = new TokenBucket(30L, RateLimits.MinuteMillis)

  /** Message searches: a burst of 30, refilled over a minute. Not the account-search bucket. */
  val messageSearches: TokenBucket = new TokenBucket(30L, RateLimits.MinuteMillis)

  /** Avatar uploads: a burst of 10, refilled over an hour. */
  val avatarUploads: TokenBucket = new TokenBucket(10L, RateLimits.HourMillis)

  /** Settings writes: a burst of 30, refilled over a minute. The client debounces; this stops a runaway loop. */
  val settingsWrites: TokenBucket = new TokenBucket(30L, RateLimits.MinuteMillis)

  def purge(nowMillis: Long): Unit =
    posts.purge(nowMillis)
    uploadBudget.purge(nowMillis)
    searches.purge(nowMillis)
    messageSearches.purge(nowMillis)
    avatarUploads.purge(nowMillis)
    settingsWrites.purge(nowMillis)

object RateLimits:
  private val MinuteMillis: Long = 60L * 1000L
  private val HourMillis: Long = 60L * MinuteMillis

  val limited: HttpResponse =
    ApiError.response(StatusCodes.TooManyRequests, "limited", "Too many requests. Try again later.")
