package com.worxbend.vesper.http

import java.util.Locale

/**
 * Turns a client address into the key rate limits count against. An IPv4 address
 * is its own key. An IPv6 address is reduced to its /64 prefix, because one
 * subscriber usually holds a whole /64 and could otherwise rotate through
 * addresses to get a fresh budget on every request.
 */
object RateLimitKey:
  private val GroupsInAddress: Int = 8
  private val GroupsInPrefix: Int = 4
  private val HexGroup = "[0-9a-f]{1,4}".r

  def of(address: String): String =
    val bare = address.trim.stripPrefix("[").stripSuffix("]").takeWhile(_ != '%').toLowerCase(Locale.ROOT)
    if !bare.contains(':') then address
    else expandedGroups(bare).fold(address)(groups => prefixKey(groups))

  private def prefixKey(groups: Vector[String]): String =
    groups.take(GroupsInPrefix).map(group => Integer.parseInt(group, 16).toHexString).mkString(":") + "::/64"

  // Expands the "::" shorthand. Returns None for anything that is not eight hex
  // groups once expanded (for example an IPv4-mapped tail); such text is then
  // used as the key unchanged.
  private def expandedGroups(bare: String): Option[Vector[String]] =
    val halves = bare.split("::", -1)
    val groups =
      if halves.length == 1 then Some(splitGroups(bare))
      else if halves.length == 2 then
        val head = splitGroups(halves(0))
        val tail = splitGroups(halves(1))
        val missing = GroupsInAddress - head.length - tail.length
        if missing < 1 then None else Some(head ++ Vector.fill(missing)("0") ++ tail)
      else None
    groups.filter(found => found.length == GroupsInAddress && found.forall(HexGroup.matches))

  private def splitGroups(part: String): Vector[String] =
    if part.isEmpty then Vector.empty else part.split(':').toVector
