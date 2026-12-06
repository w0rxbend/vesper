package com.worxbend.vesper

import java.net.URI

class AppConfigTests extends munit.FunSuite:
  private val StrongSecret = "k3vZ8pQ1xW7nR4tY9uI2oP5aS6dF0gH8jK"
  private val S3AccessKey = "s3-access-key"
  private val S3Secret = "s3-secret-value"
  private val S3Names: List[String] = List(
    "VESPER_S3_ENDPOINT",
    "VESPER_S3_REGION",
    "VESPER_S3_BUCKET",
    "VESPER_S3_ACCESS_KEY",
    "VESPER_S3_SECRET_KEY",
    "VESPER_S3_PATH_STYLE",
  )

  private def env(secure: String, secret: String): Map[String, String] =
    Map("VESPER_SECURE_COOKIE" -> secure, "LIVEKIT_API_KEY" -> "prodkey", "LIVEKIT_API_SECRET" -> secret)

  private def s3Env: Map[String, String] =
    Map(
      "VESPER_STORAGE" -> "s3",
      "VESPER_S3_ENDPOINT" -> "http://127.0.0.1:9000",
      "VESPER_S3_REGION" -> "us-east-1",
      "VESPER_S3_BUCKET" -> "vesper",
      "VESPER_S3_ACCESS_KEY" -> S3AccessKey,
      "VESPER_S3_SECRET_KEY" -> S3Secret,
      "VESPER_S3_PATH_STYLE" -> "true",
    )

  test("a TLS deployment refuses the public development secret and short secrets"):
    intercept[IllegalArgumentException](AppConfig.fromEnvironment(env("true", AppConfig.DevLiveKitSecret)))
    intercept[IllegalArgumentException](AppConfig.fromEnvironment(env("true", "short-secret")))

  test("a TLS deployment accepts a long fresh secret"):
    val config = AppConfig.fromEnvironment(env("true", StrongSecret))
    assertEquals(config.liveKit.credentials.map(_.apiSecret), Some(StrongSecret))

  test("a local run keeps working with the development secret"):
    val config = AppConfig.fromEnvironment(env("false", AppConfig.DevLiveKitSecret))
    assertEquals(config.liveKit.credentials.map(_.apiSecret), Some(AppConfig.DevLiveKitSecret))

  test("unset storage is disk and unset upload mode is proxy"):
    val config = AppConfig.fromEnvironment(Map.empty)
    assertEquals(config.storage, StorageConfig.Disk(UploadMode.Proxy))

  test("s3 storage names each missing setting and does not repeat credentials"):
    S3Names.foreach { name =>
      val thrown = intercept[IllegalArgumentException](AppConfig.fromEnvironment(s3Env - name))
      assert(thrown.getMessage.contains(name), thrown.getMessage)
      assert(!thrown.getMessage.contains(S3Secret), thrown.getMessage)
      assert(!thrown.getMessage.contains(S3AccessKey), thrown.getMessage)
    }

  test("storage other than disk or s3 is refused by name"):
    val thrown = intercept[IllegalArgumentException](AppConfig.fromEnvironment(Map("VESPER_STORAGE" -> "file")))
    assert(thrown.getMessage.contains("VESPER_STORAGE"))

  test("s3 settings parse and the config text hides both credentials"):
    val config = AppConfig.fromEnvironment(s3Env + ("VESPER_UPLOAD_MODE" -> "direct"))
    val settings = S3Settings(
      URI.create("http://127.0.0.1:9000"),
      "us-east-1",
      "vesper",
      S3AccessKey,
      S3Secret,
      true,
    )
    assertEquals(config.storage, StorageConfig.S3(settings, UploadMode.Direct))
    val printed = config.toString
    assert(!printed.contains(S3Secret))
    assert(!printed.contains(S3AccessKey))

  test("an unset upload mode is proxy"):
    val config = AppConfig.fromEnvironment(s3Env)
    assertEquals(config.storage, StorageConfig.S3(storedSettings, UploadMode.Proxy))

  test("unset file and quota caps are zero and the daily budget covers 10 GiB"):
    val config = AppConfig.fromEnvironment(Map.empty)
    assertEquals(config.maxFileBytes, 0L)
    assertEquals(config.accountQuotaBytes, 0L)
    assertEquals(config.uploadBudgetBytes, 10L * 1024L * 1024L * 1024L)

  test("a negative byte cap is refused by name"):
    val thrown = intercept[IllegalArgumentException](AppConfig.fromEnvironment(Map("VESPER_MAX_FILE_BYTES" -> "-1")))
    assert(thrown.getMessage.contains("VESPER_MAX_FILE_BYTES"))

  test("a negative account quota is refused by name"):
    val thrown =
      intercept[IllegalArgumentException](AppConfig.fromEnvironment(Map("VESPER_ACCOUNT_QUOTA_BYTES" -> "-1")))
    assert(thrown.getMessage.contains("VESPER_ACCOUNT_QUOTA_BYTES"))

  test("a negative daily upload budget is refused by name"):
    val thrown =
      intercept[IllegalArgumentException](AppConfig.fromEnvironment(Map("VESPER_UPLOAD_BUDGET_BYTES" -> "-1")))
    assert(thrown.getMessage.contains("VESPER_UPLOAD_BUDGET_BYTES"))

  test("disk storage with direct uploads is refused by name"):
    val thrown = intercept[IllegalArgumentException](
      AppConfig.fromEnvironment(Map("VESPER_STORAGE" -> "disk", "VESPER_UPLOAD_MODE" -> "direct")),
    )
    assert(thrown.getMessage.contains("VESPER_UPLOAD_MODE"))
    assert(thrown.getMessage.contains("VESPER_STORAGE"))

  private def storedSettings: S3Settings =
    S3Settings(URI.create("http://127.0.0.1:9000"), "us-east-1", "vesper", S3AccessKey, S3Secret, true)
