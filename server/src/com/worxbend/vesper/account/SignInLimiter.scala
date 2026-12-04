package com.worxbend.vesper.account

import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Sliding-window limits on sign-in, with two keys:
 *
 *  - Per client address: every password check counts, so one address cannot spray
 *    passwords across many emails.
 *  - Per email: only wrong passwords count, and the ceiling is several times the
 *    per-address limit. One address alone can never lock someone else's account;
 *    an attacker needs many addresses to do so.
 *
 * A refused attempt is never recorded on either key. So a lock always expires one
 * window after the attacker stops, and a blocked address cannot keep extending the
 * lock on a victim's email.
 *
 * Counters live in memory, which is correct for the single server process this
 * app runs as. A second instance would need a shared store.
 */
final class SignInLimiter(limits: SignInLimits):
  private val attempts = new ConcurrentHashMap[String, Vector[Long]]()

  /**
   * Answers whether a password check may run now. When it may, the attempt is
   * counted against the address. The email key is only read here.
   */
  def tryAcquire(clientAddress: String, email: String, nowMillis: Long): Boolean =
    count(emailKey(email), nowMillis) < limits.failuresPerEmail &&
      recordIfUnder(addressKey(clientAddress), limits.attemptsPerAddress, nowMillis)

  /** Counts one wrong password against the email. */
  def failed(email: String, nowMillis: Long): Unit =
    recordIfUnder(emailKey(email), limits.failuresPerEmail, nowMillis)
    ()

  /** A successful sign-in clears the email counter; the address counter keeps running. */
  def succeeded(email: String): Unit =
    attempts.remove(emailKey(email))
    ()

  /** Drops keys with no attempt inside the window. Called periodically so the map stays bounded. */
  def purge(nowMillis: Long): Unit =
    val cutoff = nowMillis - limits.windowMillis
    attempts.entrySet().removeIf(entry => entry.getValue.lastOption.forall(_ <= cutoff))
    ()

  private def emailKey(email: String): String =
    "email:" + email.trim.toLowerCase(Locale.ROOT)

  private def addressKey(clientAddress: String): String =
    "address:" + clientAddress

  private def count(key: String, nowMillis: Long): Int =
    val cutoff = nowMillis - limits.windowMillis
    val stored = attempts.get(key)
    if stored == null then 0 else stored.count(_ > cutoff)

  // The check and the append happen inside one compute call, so concurrent
  // attempts on the same key can never push it past its limit. The kept vector is
  // never longer than the limit, which bounds memory per key.
  private def recordIfUnder(key: String, limit: Int, nowMillis: Long): Boolean =
    val cutoff = nowMillis - limits.windowMillis
    var admitted = false
    attempts.compute(
      key,
      (_, previous) =>
        val kept = if previous == null then Vector.empty else previous.dropWhile(_ <= cutoff)
        admitted = kept.length < limit
        if admitted then kept :+ nowMillis else kept,
    )
    admitted

final case class SignInLimits(attemptsPerAddress: Int, failuresPerEmail: Int, windowMillis: Long)

object SignInLimiter:
  val WindowMillis: Long = 15L * 60L * 1000L
  val Defaults: SignInLimits = SignInLimits(attemptsPerAddress = 10, failuresPerEmail = 50, windowMillis = WindowMillis)
