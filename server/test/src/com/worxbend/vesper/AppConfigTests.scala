package com.worxbend.vesper

class AppConfigTests extends munit.FunSuite:
  private val StrongSecret = "k3vZ8pQ1xW7nR4tY9uI2oP5aS6dF0gH8jK"

  private def env(secure: String, secret: String): Map[String, String] =
    Map("VESPER_SECURE_COOKIE" -> secure, "LIVEKIT_API_KEY" -> "prodkey", "LIVEKIT_API_SECRET" -> secret)

  test("a TLS deployment refuses the public development secret and short secrets"):
    intercept[IllegalArgumentException](AppConfig.fromEnvironment(env("true", AppConfig.DevLiveKitSecret)))
    intercept[IllegalArgumentException](AppConfig.fromEnvironment(env("true", "short-secret")))

  test("a TLS deployment accepts a long fresh secret"):
    val config = AppConfig.fromEnvironment(env("true", StrongSecret))
    assertEquals(config.liveKit.credentials.map(_.apiSecret), Some(StrongSecret))

  test("a local run keeps working with the development secret"):
    val config = AppConfig.fromEnvironment(env("false", AppConfig.DevLiveKitSecret))
    assertEquals(config.liveKit.credentials.map(_.apiSecret), Some(AppConfig.DevLiveKitSecret))
