package com.worxbend.vesper.http

class TokenBucketTests extends munit.FunSuite:
  test("a key spends its burst, is refused, and refills at the steady rate"):
    val bucket = new TokenBucket(capacity = 3L, refillMillis = 3000L)
    (1 to 3).foreach(_ => assert(bucket.tryTake("ada", 1L, 0L)))
    assert(!bucket.tryTake("ada", 1L, 0L))
    assert(bucket.tryTake("bea", 1L, 0L))
    assert(!bucket.tryTake("ada", 1L, 999L))
    assert(bucket.tryTake("ada", 1L, 1000L))
    assert(!bucket.tryTake("ada", 1L, 1000L))

  test("a cost larger than the tokens left is refused and takes nothing"):
    val bucket = new TokenBucket(capacity = 100L, refillMillis = 1000L)
    assert(bucket.tryTake("ada", 60L, 0L))
    assert(!bucket.tryTake("ada", 50L, 0L))
    assert(bucket.tryTake("ada", 40L, 0L))

  test("a refused attempt does not delay the refill"):
    val bucket = new TokenBucket(capacity = 2L, refillMillis = 2000L)
    (1 to 2).foreach(_ => assert(bucket.tryTake("ada", 1L, 0L)))
    (1 to 10).foreach(n => assert(!bucket.tryTake("ada", 1L, n * 10L)))
    assert(bucket.tryTake("ada", 1L, 1000L))
