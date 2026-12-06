package com.worxbend.vesper

import java.nio.file.Path
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.actor.typed.ActorRef
import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.Props
import org.apache.pekko.actor.typed.scaladsl.adapter.ClassicActorSystemOps
import org.apache.pekko.http.scaladsl.Http
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRoutes
import com.worxbend.vesper.account.AccountSearch
import com.worxbend.vesper.account.AccountSearchRoutes
import com.worxbend.vesper.account.AccountTables
import com.worxbend.vesper.account.Accounts
import com.worxbend.vesper.account.SessionCookie
import com.worxbend.vesper.account.Sessions
import com.worxbend.vesper.account.SignInLimiter
import com.worxbend.vesper.call.CallPresence
import com.worxbend.vesper.call.CallRoster
import com.worxbend.vesper.call.CallRoutes
import com.worxbend.vesper.call.Calls
import com.worxbend.vesper.call.JoinTokens
import com.worxbend.vesper.call.LiveKitRooms
import com.worxbend.vesper.call.PresenceDeps
import com.worxbend.vesper.contact.Bookmarks
import com.worxbend.vesper.contact.ContactRoutes
import com.worxbend.vesper.contact.ContactTables
import com.worxbend.vesper.contact.Contacts
import com.worxbend.vesper.file.BlobStore
import com.worxbend.vesper.file.FileDisk
import com.worxbend.vesper.file.FileRoutes
import com.worxbend.vesper.file.FileTables
import com.worxbend.vesper.file.Files
import com.worxbend.vesper.file.LocalDiskBlobStore
import com.worxbend.vesper.file.MoveReport
import com.worxbend.vesper.file.MoveToStorage
import com.worxbend.vesper.file.ObjectArchive
import com.worxbend.vesper.file.PartPlan
import com.worxbend.vesper.file.PartTargets
import com.worxbend.vesper.file.S3BlobStore
import com.worxbend.vesper.file.UploadCaps
import com.worxbend.vesper.file.UploadPolicy
import com.worxbend.vesper.file.UploadRoutes
import com.worxbend.vesper.file.UploadTables
import com.worxbend.vesper.file.Uploads
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.RequestGuards
import com.worxbend.vesper.message.DeletionRoutes
import com.worxbend.vesper.message.DeletionTables
import com.worxbend.vesper.message.Deletions
import com.worxbend.vesper.message.MessageRoutes
import com.worxbend.vesper.message.MessageTables
import com.worxbend.vesper.message.Messages
import com.worxbend.vesper.presence.Presence
import com.worxbend.vesper.profile.AvatarRoutes
import com.worxbend.vesper.profile.Avatars
import com.worxbend.vesper.profile.ProfileNotices
import com.worxbend.vesper.profile.ProfileRoutes
import com.worxbend.vesper.profile.Settings
import com.worxbend.vesper.profile.SettingsRoutes
import com.worxbend.vesper.room.ReadMarkerRoutes
import com.worxbend.vesper.room.ReadMarkerTables
import com.worxbend.vesper.room.ReadMarkers
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.RoomRoutes
import com.worxbend.vesper.room.RoomTables
import com.worxbend.vesper.room.Rooms
import com.worxbend.vesper.search.Search
import com.worxbend.vesper.search.SearchRoutes
import com.worxbend.vesper.socket.RoomHub
import com.worxbend.vesper.socket.RoomSocket
import com.worxbend.vesper.socket.SocketServices
import com.worxbend.vesper.web.StaticSite

import scala.concurrent.Await
import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.concurrent.duration.Duration
import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration

object App:
  private val StopWait: FiniteDuration = FiniteDuration(10, TimeUnit.SECONDS)
  private val SessionCheckEvery: FiniteDuration = 60.seconds
  private val HousekeepingEvery: FiniteDuration = 1.minute
  // Long enough to absorb a page reload without contacts seeing the account blink offline.
  private val PresenceGrace: FiniteDuration = 2.seconds
  private val MoveReaders: Int = 1
  private val MoveFailed: Int = 1

  def main(args: Array[String]): Unit =
    if moveRequested(args) then finishMove(moveFiles(AppConfig.fromEnvironment(sys.env)))
    else listen(AppConfig.fromEnvironment(sys.env)).untilStopped()

  private def moveRequested(args: Array[String]): Boolean =
    args.length == 1 && args(0) == "--move-files"

  /** Copies disk message files into the configured bucket. Requires `VESPER_STORAGE=s3`. */
  def moveFiles(config: AppConfig): MoveReport =
    val objects = openMoveArchive(config)
    try moveStoredFiles(config, objects)
    finally objects.close()

  private[vesper] def moveStoredFiles(config: AppConfig, objects: ObjectArchive): MoveReport =
    val store = Store.open(config.database, MoveReaders)
    try
      createTables(store)
      new MoveToStorage(store, FileDisk.forDatabase(config.database), objects).run()
    finally store.close()

  private def openMoveArchive(config: AppConfig): S3BlobStore =
    config.storage match
      case StorageConfig.S3(settings, mode) => S3BlobStore.open(settings, mode)
      case StorageConfig.Disk(_) =>
        throw IllegalArgumentException("VESPER_STORAGE=s3 is required to move files.")

  private def finishMove(report: MoveReport): Unit =
    System.out.println(MoveReport.text(report))
    if report.failed.nonEmpty then sys.exit(MoveFailed)

  /** A local server on `port` (0 picks a free one) with the default settings. */
  def listen(database: Path, port: Int): Running =
    listen(AppConfig.local(database).copy(port = port))

  def listen(config: AppConfig): Running =
    val system = ActorSystem("vesper")
    val store = openStore(system, config)
    try started(system, store, config)
    catch
      case failure: Exception =>
        release(system, store, None)
        throw failure

  private def openStore(system: ActorSystem, config: AppConfig): Store =
    try Store.open(config.database, system.settings.config.getInt("vesper.store.reader-connections"))
    catch
      case failure: Exception =>
        system.terminate()
        throw failure

  private def started(system: ActorSystem, store: Store, config: AppConfig): Running =
    requireUploadMode(config)
    createTables(store)
    warnIfCallsDisabled(system, config)
    val wiring = new Wiring(config, store, system)
    try bindRunning(system, store, config, wiring)
    catch
      case failure: Exception =>
        wiring.blobs.close()
        throw failure

  private def bindRunning(system: ActorSystem, store: Store, config: AppConfig, wiring: Wiring): Running =
    val bound = Await.result(bind(system, config, wiring.route), StopWait)
    system.log.info("Vesper listening on {}:{}", config.bindHost, bound.localAddress.getPort)
    new Running(system, bound.addToCoordinatedShutdown(StopWait)(using system), store, wiring.blobs)

  private def createTables(store: Store): Unit =
    AccountTables.create(store)
    RoomTables.create(store)
    ContactTables.create(store)
    MessageTables.create(store)
    ReadMarkerTables.create(store, System.currentTimeMillis())
    FileTables.create(store)
    UploadTables.create(store)
    DeletionTables.create(store)
    RoomTables.adoptLegacyCalls(store)
    MessageTables.backfill(store)
    FileTables.backfill(store)
    store.optimizeAllTables()

  private def requireUploadMode(config: AppConfig): Unit =
    config.storage match
      case StorageConfig.Disk(UploadMode.Direct) =>
        throw IllegalArgumentException("VESPER_UPLOAD_MODE=direct requires VESPER_STORAGE=s3.")
      case StorageConfig.Disk(_) => ()
      case StorageConfig.S3(_, _) => ()

  private def warnIfCallsDisabled(system: ActorSystem, config: AppConfig): Unit =
    if config.liveKit.credentials.isEmpty then
      system.log.warning(
        "LIVEKIT_API_KEY or LIVEKIT_API_SECRET is not set. Calls answer 503 and webhooks are refused; " +
          "accounts, rooms, and the log work.",
      )

  /** Builds every service and route once. Kept as a class so the dependencies read top to bottom. */
  private final class Wiring(config: AppConfig, store: Store, system: ActorSystem):
    private given ActorSystem = system
    private val database: ExecutionContext = system.dispatchers.lookup("vesper.database-dispatcher")
    private val liveKitPool: ExecutionContext = system.dispatchers.lookup("vesper.livekit-dispatcher")
    private val random = new SecureRandom()

    private val guards = new RequestGuards(config, system.log)
    private val sessions = new Sessions(store, random)
    private val api = new ApiSupport(sessions, new SessionCookie(config.secureCookie), database)
    private val search = new AccountSearch(store)
    private val contacts = new Contacts(store, search)
    private val rooms = new Rooms(store, search, contacts)
    private val accounts = new Accounts(store, random)
    private val accountPresence = new Presence(store, database)
    private val hub = new RoomHub(spawn(RoomHub(PresenceGrace, accountPresence), "room-hub"))
    private val messages = new Messages(store, rooms, message => hub.posted(message, membersOf(message.roomId)))

    // Messages and files reach every member's sockets. The callers already run on the database
    // dispatcher, after their write committed, so this read blocks nothing else.
    private def membersOf(roomId: RoomId): Vector[AccountId] =
      store.read(sql => rooms.memberIds(sql, roomId))
    private val disk = FileDisk.forDatabase(config.database)
    disk.sweepStaged()
    val blobs: BlobStore = openBlobs()

    private def openBlobs(): BlobStore =
      config.storage match
        case StorageConfig.Disk(_) => new LocalDiskBlobStore(disk)
        case StorageConfig.S3(settings, mode) => S3BlobStore.open(settings, mode)
    private val files = new Files(store, rooms, blobs)
    private val deletions = new Deletions(store, rooms, files, hub.deleted)
    private val limiter = new SignInLimiter(SignInLimiter.Defaults)
    private val rateLimits = new RateLimits(config.uploadBudgetBytes)
    private val uploads = new Uploads(store, files, blobs, new UploadPolicy(rateLimits.uploadBudget, uploadCaps()))
    private val partTargets = new PartTargets(blobs, storageMode(config.storage))
    private val messageSearch = new Search(store, Search.StatementTimeoutMillis)
    private val roster = new CallRoster

    // Calls needs to tell presence about a new call; presence needs Calls to end one.
    // The reference is filled before any request can start a call.
    @volatile private var presence: Option[ActorRef[CallPresence.Command]] = None
    private val calls = new Calls(
      store,
      rooms,
      messages,
      new JoinTokens(config.liveKit.credentials),
      config.liveKit.browserUrl,
      opening =>
        hub.ring(opening)
        presence.foreach(_ ! CallPresence.Opened(opening)),
    )
    presence = Some(
      spawn(
        CallPresence(
          new PresenceDeps(
            calls,
            rooms,
            LiveKitRooms(config.liveKit.apiUrl, config.liveKit.credentials),
            hub,
            roster,
            config.callTiming,
            database,
            liveKitPool,
          ),
        ),
        "call-presence",
      ),
    )
    private val presenceRef: ActorRef[CallPresence.Command] = presence.get

    scheduleHousekeeping()

    val route: Route =
      handleExceptions(guards.exceptions):
        handleRejections(guards.rejections):
          guards.securityHeaders:
            guards.unsafeMethodOrigin:
              concat(apiRoutes, staticRoute)

    private def apiRoutes: Route =
      concat(
        healthRoute,
        new AccountRoutes(accounts, sessions, api, limiter, guards.clientAddress).route,
        new AccountSearchRoutes(api, search, rateLimits.searches).route,
        new SearchRoutes(api, messageSearch, rateLimits.messageSearches).route,
        new ProfileRoutes(api, accounts, profileNotices).route,
        new SettingsRoutes(api, new Settings(store), rateLimits.settingsWrites, profileNotices).route,
        new AvatarRoutes(api, new Avatars(store), disk, rateLimits.avatarUploads).route,
        new ContactRoutes(api, contacts, new Bookmarks(store, search), accountPresence).route,
        new CallRoutes(api, calls, config.liveKit.credentials, presenceRef, system.log).route,
        new RoomRoutes(api, rooms, roster.participants, hub).route,
        new ReadMarkerRoutes(api, new ReadMarkers(store, rooms), hub).route,
        new MessageRoutes(api, messages, files, deletions, rateLimits.posts).route,
        new DeletionRoutes(api, deletions).route,
        new FileRoutes(
          api,
          files,
          blobs,
          rateLimits.uploadBudget,
          file => hub.shared(file, membersOf(file.roomId)),
        ).route,
        new UploadRoutes(
          api,
          uploads,
          partTargets,
          file => hub.shared(file, membersOf(file.roomId)),
        ).route,
        new RoomSocket(
          api,
          new SocketServices(hub, rooms, calls, sessions, database, SessionCheckEvery),
          guards.webSocketOrigin,
        ).route,
      )

    private object profileNotices extends ProfileNotices:
      def settingsChanged(accountId: AccountId, version: Long): Unit =
        hub.settingsChanged(accountId, version)

      def presenceInputsChanged(accountId: AccountId): Unit =
        hub.presenceShifted(accountPresence.refresh(accountId))

    private def staticRoute: Route =
      config.webDirectory match
        case Some(directory) => new StaticSite(directory, config.liveKit.browserUrl, storageEndpoint()).route
        case None => reject

    private def healthRoute: Route =
      path("health"):
        get:
          complete(HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`text/plain(UTF-8)`, "ok")))

    // Expired sessions and idle rate-limit keys are cleared, and the WAL is
    // truncated, off the request path.
    private def scheduleHousekeeping(): Unit =
      system.scheduler.scheduleWithFixedDelay(HousekeepingEvery, HousekeepingEvery) { () =>
        val now = System.currentTimeMillis()
        limiter.purge(now)
        rateLimits.purge(now)
        onDatabaseLogged("Expired session purge")(sessions.purgeExpired(now))
        onDatabaseLogged("Tombstone purge")(MessageTables.purgeTombstones(store, now))
        onDatabaseLogged("WAL checkpoint")(store.checkpoint())
        onDatabaseLogged("Idle upload abort")(uploads.abortIdle(now))
      }(using system.dispatcher)
      ()

    private def uploadCaps(): UploadCaps =
      UploadCaps(config.maxFileBytes, config.accountQuotaBytes, maxPartBytes(), config.uploadIdle.toMillis)

    private def maxPartBytes(): Long =
      storageMode(config.storage) match
        case UploadMode.Proxy => PartPlan.ProxyPartMaxBytes
        case UploadMode.Direct => PartPlan.MaxObjectBytes

    private def storageEndpoint(): String =
      config.storage match
        case StorageConfig.Disk(_) => ""
        case StorageConfig.S3(settings, _) => settings.endpoint.toString

    private def storageMode(storage: StorageConfig): UploadMode =
      storage match
        case StorageConfig.Disk(mode) => mode
        case StorageConfig.S3(_, mode) => mode

    private def onDatabaseLogged(task: String)(work: => Unit): Unit =
      Future(work)(using database).failed.foreach { failure =>
        system.log.warning("{} failed: {}", task, failure.toString)
      }(using system.dispatcher)

    private def spawn[A](behavior: Behavior[A], name: String): ActorRef[A] =
      new ClassicActorSystemOps(system).spawn(behavior, name, Props.empty)

  private def bind(system: ActorSystem, config: AppConfig, route: Route): Future[Http.ServerBinding] =
    Http(system).newServerAt(config.bindHost, config.port).bind(Route.toFunction(route)(using system))

  private def release(system: ActorSystem, store: Store, blobs: Option[BlobStore]): Unit =
    try
      system.terminate()
      Await.result(system.whenTerminated, StopWait)
    finally closeResources(store, blobs)

  private def closeResources(store: Store, blobs: Option[BlobStore]): Unit =
    try blobs.foreach(_.close())
    finally store.close()

  final class Running private[App] (
    system: ActorSystem,
    binding: Http.ServerBinding,
    store: Store,
    blobs: BlobStore,
  ):
    def port: Int = binding.localAddress.getPort

    def stop(): Unit = release(system, store, Some(blobs))

    def untilStopped(): Unit =
      try Await.result(system.whenTerminated, Duration.Inf)
      finally closeResources(store, Some(blobs))
