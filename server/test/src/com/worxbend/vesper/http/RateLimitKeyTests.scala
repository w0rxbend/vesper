package com.worxbend.vesper.http

class RateLimitKeyTests extends munit.FunSuite:
  test("an IPv4 address is its own key"):
    assertEquals(RateLimitKey.of("203.0.113.7"), "203.0.113.7")

  test("IPv6 addresses in one /64 share a key, in full or shorthand form"):
    assertEquals(RateLimitKey.of("2001:db8:0:1:0:0:0:1"), "2001:db8:0:1::/64")
    assertEquals(RateLimitKey.of("2001:DB8:0:1::abcd"), "2001:db8:0:1::/64")
    assertEquals(RateLimitKey.of("[2001:0db8:0000:0001::1]"), "2001:db8:0:1::/64")
    assertEquals(RateLimitKey.of("fe80::1%eth0"), "fe80:0:0:0::/64")
    assertEquals(RateLimitKey.of("::1"), "0:0:0:0::/64")

  test("text that is not a plain IPv6 address is used unchanged"):
    assertEquals(RateLimitKey.of("::ffff:203.0.113.7"), "::ffff:203.0.113.7")
    assertEquals(RateLimitKey.of("1:2:3"), "1:2:3")
    assertEquals(RateLimitKey.of("unknown"), "unknown")
