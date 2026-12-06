package com.worxbend.vesper

import java.net.URI
import java.nio.file.Path
import java.util.Locale

import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration

/** Everything the server reads from its environment, parsed once at start. */
final case class AppConfig(
  bindHost: String,
  port: Int,
  database: Path,
  allowedOrigins: Set[String],
  secureCookie: Boolean,
  trustProxy: Boolean,
  webDirectory: Option[Path],
  liveKit: LiveKitConfig,
  callTiming: CallTiming,
  storage: StorageConfig,
  maxFileBytes: Long,
  accountQuotaBytes: Long,
  uploadBudgetBytes: Long,
  uploadIdle: FiniteDuration,
)

/**
 * How the server reaches LiveKit.
 *
 * `browserUrl` goes into every token response; the browser connects there.
 * `apiUrl` is what this process uses for RoomService calls; it can differ when
 * LiveKit sits behind a proxy that the server bypasses.
 */
final case class LiveKitConfig(
  browserUrl: String,
  apiUrl: String,
  credentials: Option[LiveKitCredentials],
)

final case class LiveKitCredentials(apiKey: String, apiSecret: String)

/** Call timers. Production uses the defaults; tests shorten them. */
final case class CallTiming(ringTimeout: FiniteDuration, reconcileEvery: FiniteDuration)

object CallTiming:
  val Default: CallTiming = CallTiming(60.seconds, 30.seconds)

object AppConfig:
  val DefaultOrigins: Set[String] = Set("http://localhost:5173", "http://127.0.0.1:5173")
  val DefaultLiveKitUrl: String = "ws://127.0.0.1:7880"

  /** The public development secret from livekit.yaml and .env.example. */
  val DevLiveKitSecret: String = "vesper-dev-secret-change-me-0123456789abcdef"
  val MinLiveKitSecretLength: Int = 32

  /** One declared 10 GiB session must open. `Uploads.charge` spends that whole size. */
  val DefaultUploadBudgetBytes: Long = 10L * 1024L * 1024L * 1024L

  /** Settings for a local run or a test: loopback, given database, no LiveKit credentials. */
  def local(database: Path): AppConfig =
    AppConfig(
      bindHost = "127.0.0.1",
      port = 8080,
      database = database,
      allowedOrigins = DefaultOrigins,
      secureCookie = false,
      trustProxy = false,
      webDirectory = None,
      liveKit = LiveKitConfig(DefaultLiveKitUrl, apiUrlFor(DefaultLiveKitUrl), None),
      callTiming = CallTiming.Default,
      storage = StorageConfig.Disk(UploadMode.Proxy),
      maxFileBytes = 0L,
      accountQuotaBytes = 0L,
      uploadBudgetBytes = DefaultUploadBudgetBytes,
      uploadIdle = 24.hours,
    )

  /** Reads the variables documented in tasks/rebuild-spec.md. Fails fast on malformed values. */
  def fromEnvironment(env: Map[String, String]): AppConfig =
    def text(name: String): Option[String] = optional(env, name)
    val browserUrl = text("LIVEKIT_URL").getOrElse(DefaultLiveKitUrl)
    val config = AppConfig(
      bindHost = text("VESPER_BIND").getOrElse("127.0.0.1"),
      port = text("VESPER_PORT").map(parsePort).getOrElse(8080),
      database = Path.of(text("VESPER_DB").getOrElse("vesper.sqlite")),
      allowedOrigins = text("VESPER_ORIGINS").map(parseOrigins).getOrElse(DefaultOrigins),
      secureCookie = text("VESPER_SECURE_COOKIE").exists(parseFlag("VESPER_SECURE_COOKIE")),
      trustProxy = text("VESPER_TRUST_PROXY").exists(parseFlag("VESPER_TRUST_PROXY")),
      webDirectory = text("VESPER_WEB_DIR").map(Path.of(_)),
      liveKit = LiveKitConfig(
        browserUrl = requireUrl("LIVEKIT_URL", browserUrl),
        apiUrl = requireUrl("LIVEKIT_API_URL", text("LIVEKIT_API_URL").getOrElse(apiUrlFor(browserUrl))),
        credentials = credentials(text("LIVEKIT_API_KEY"), text("LIVEKIT_API_SECRET")),
      ),
      callTiming = CallTiming.Default,
      storage = storageConfig(env),
      maxFileBytes = parseBytes("VESPER_MAX_FILE_BYTES", text("VESPER_MAX_FILE_BYTES"), 0L),
      accountQuotaBytes = parseBytes("VESPER_ACCOUNT_QUOTA_BYTES", text("VESPER_ACCOUNT_QUOTA_BYTES"), 0L),
      uploadBudgetBytes = parseBytes(
        "VESPER_UPLOAD_BUDGET_BYTES",
        text("VESPER_UPLOAD_BUDGET_BYTES"),
        DefaultUploadBudgetBytes,
      ),
      uploadIdle = 24.hours,
    )
    requireProductionSecret(config)
    config

  /**
   * A TLS deployment (VESPER_SECURE_COOKIE=true) must not run with the public dev
   * secret or a short one: whoever knows the secret can mint call tokens for every
   * room and forge LiveKit webhooks.
   */
  private def requireProductionSecret(config: AppConfig): Unit =
    config.liveKit.credentials.foreach { credentials =>
      val weak =
        credentials.apiSecret == DevLiveKitSecret || credentials.apiSecret.length < MinLiveKitSecretLength
      if config.secureCookie && weak then
        throw IllegalArgumentException(
          s"LIVEKIT_API_SECRET must be a fresh random secret of at least $MinLiveKitSecretLength characters " +
            "when VESPER_SECURE_COOKIE=true; the development secret is public.",
        )
    }

  /** Lower-cases scheme and host and drops a trailing slash, so origins compare as strings. */
  def normalizeOrigin(raw: String): String =
    raw.trim.toLowerCase(Locale.ROOT).stripSuffix("/")

  /** `ws://host` becomes `http://host` and `wss://host` becomes `https://host`. */
  def apiUrlFor(browserUrl: String): String =
    if browserUrl.startsWith("wss://") then "https://" + browserUrl.stripPrefix("wss://")
    else if browserUrl.startsWith("ws://") then "http://" + browserUrl.stripPrefix("ws://")
    else browserUrl

  private def storageConfig(env: Map[String, String]): StorageConfig =
    val mode = uploadMode(optional(env, "VESPER_UPLOAD_MODE"))
    optional(env, "VESPER_STORAGE").getOrElse("disk") match
      case "disk" => diskStorage(mode)
      case "s3" => StorageConfig.S3(s3Settings(env), mode)
      case other => throw IllegalArgumentException(s"VESPER_STORAGE must be disk or s3, got '$other'.")

  private def diskStorage(mode: UploadMode): StorageConfig =
    mode match
      case UploadMode.Direct =>
        throw IllegalArgumentException("VESPER_UPLOAD_MODE=direct requires VESPER_STORAGE=s3.")
      case UploadMode.Proxy => StorageConfig.Disk(mode)

  private def parseBytes(name: String, raw: Option[String], whenUnset: Long): Long =
    raw.map(value => parseByteCount(name, value)).getOrElse(whenUnset)

  private def parseByteCount(name: String, raw: String): Long =
    raw.toLongOption.filter(_ >= 0L) match
      case Some(value) => value
      case None => throw IllegalArgumentException(s"$name must be a non-negative integer, got '$raw'.")

  private def s3Settings(env: Map[String, String]): S3Settings =
    S3Settings(
      endpoint = parseEndpoint(required(env, "VESPER_S3_ENDPOINT")),
      region = required(env, "VESPER_S3_REGION"),
      bucket = parseBucket(required(env, "VESPER_S3_BUCKET")),
      accessKey = required(env, "VESPER_S3_ACCESS_KEY"),
      secretKey = required(env, "VESPER_S3_SECRET_KEY"),
      pathStyle = parseFlag("VESPER_S3_PATH_STYLE")(required(env, "VESPER_S3_PATH_STYLE")),
    )

  private def uploadMode(raw: Option[String]): UploadMode =
    raw.getOrElse("proxy") match
      case "proxy" => UploadMode.Proxy
      case "direct" => UploadMode.Direct
      case other => throw IllegalArgumentException(s"VESPER_UPLOAD_MODE must be direct or proxy, got '$other'.")

  private def optional(env: Map[String, String], name: String): Option[String] =
    env.get(name).map(_.trim).filter(_.nonEmpty)

  private def required(env: Map[String, String], name: String): String =
    optional(env, name).getOrElse(throw IllegalArgumentException(s"$name is required when VESPER_STORAGE=s3."))

  private def parseEndpoint(raw: String): URI =
    if raw.contains('@') then refuseEndpoint("must not contain user info")
    else
      val uri = URI.create(raw)
      val scheme = Option(uri.getScheme).getOrElse("")
      if scheme != "http" && scheme != "https" || Option(uri.getHost).isEmpty then
        refuseEndpoint("must be an http or https URL")
      else uri

  private def refuseEndpoint(reason: String): Nothing =
    throw IllegalArgumentException(s"VESPER_S3_ENDPOINT $reason.")

  private def parseBucket(raw: String): String =
    if raw.contains('/') || raw.exists(_.isWhitespace) then
      throw IllegalArgumentException("VESPER_S3_BUCKET must be a single bucket name.")
    else raw

  private def credentials(key: Option[String], secret: Option[String]): Option[LiveKitCredentials] =
    for
      apiKey <- key
      apiSecret <- secret
    yield LiveKitCredentials(apiKey, apiSecret)

  private def parsePort(raw: String): Int =
    raw.toIntOption.filter(port => port >= 0 && port <= 65535) match
      case Some(port) => port
      case None => throw IllegalArgumentException(s"VESPER_PORT must be a port number, got '$raw'.")

  private def parseOrigins(raw: String): Set[String] =
    raw.split(',').iterator.map(normalizeOrigin).filter(_.nonEmpty).toSet

  private def parseFlag(name: String)(raw: String): Boolean =
    raw.toLowerCase(Locale.ROOT) match
      case "true" | "1" | "yes" => true
      case "false" | "0" | "no" => false
      case _ => throw IllegalArgumentException(s"$name must be true or false, got '$raw'.")

  private def requireUrl(name: String, raw: String): String =
    val scheme = Option(URI.create(raw).getScheme).getOrElse("")
    if Set("ws", "wss", "http", "https").contains(scheme) then raw.stripSuffix("/")
    else throw IllegalArgumentException(s"$name must be a ws, wss, http, or https URL, got '$raw'.")
