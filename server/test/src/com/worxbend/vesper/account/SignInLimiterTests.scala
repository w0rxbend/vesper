package com.worxbend.vesper.account

class SignInLimiterTests extends munit.FunSuite:
  private val Window = 1000L
  private val Limits = SignInLimits(attemptsPerAddress = 3, failuresPerEmail = 5, windowMillis = Window)

  test("wrong passwords from many addresses lock the email once the per-email ceiling is reached"):
    val limiter = new SignInLimiter(Limits)
    (1 to 5).foreach { n =>
      assert(limiter.tryAcquire(s"10.0.0.$n", "ada@example.com", 0L))
      limiter.failed("ada@example.com", 0L)
    }
    assert(!limiter.tryAcquire("10.0.1.1", "ada@example.com", 0L))
    assert(limiter.tryAcquire("10.0.1.1", "bea@example.com", 0L))

  test("refused attempts are not recorded, so a lock expires one window after the attacker stops"):
    val limiter = new SignInLimiter(Limits)
    (1 to 5).foreach { n =>
      assert(limiter.tryAcquire(s"10.0.0.$n", "ada@example.com", 0L))
      limiter.failed("ada@example.com", 0L)
    }
    (1 to 20).foreach(n => assert(!limiter.tryAcquire(s"10.0.2.$n", "Ada@Example.com ", Window - 1)))
    assert(limiter.tryAcquire("10.0.3.1", "ada@example.com", Window))

  test("a blocked address is refused without touching the email key"):
    val limiter = new SignInLimiter(Limits)
    (1 to 3).foreach(_ => assert(limiter.tryAcquire("10.0.0.1", "nobody@example.com", 0L)))
    (1 to 10).foreach(_ => assert(!limiter.tryAcquire("10.0.0.1", "ada@example.com", 0L)))
    (1 to 3).foreach(n => assert(limiter.tryAcquire(s"10.0.1.$n", "ada@example.com", 0L)))

  test("a successful sign-in clears the email counter"):
    val limiter = new SignInLimiter(Limits)
    (1 to 4).foreach(_ => limiter.failed("ada@example.com", 0L))
    limiter.succeeded("ada@example.com")
    (1 to 3).foreach(n => assert(limiter.tryAcquire(s"10.0.0.$n", "ada@example.com", 0L)))
