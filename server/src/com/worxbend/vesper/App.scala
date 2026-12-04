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

import com.worxbend.vesper.account.AccountRoutes
import com.worxbend.vesper.account.AccountSearch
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
import com.worxbend.vesper.file.FileDisk
import com.worxbend.vesper.file.FileRoutes
import com.worxbend.vesper.file.FileTables
import com.worxbend.vesper.file.Files
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.RequestGuards
import com.worxbend.vesper.message.DeletionRoutes
import com.worxbend.vesper.message.DeletionTables
import com.worxbend.vesper.message.Deletions
import com.worxbend.vesper.message.MessageRoutes
import com.worxbend.vesper.message.MessageTables
import com.worxbend.vesper.message.Messages
import com.worxbend.vesper.room.RoomRoutes
import com.worxbend.vesper.room.RoomTables
import com.worxbend.vesper.room.Rooms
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

  def main(args: Array[String]): Unit =
    listen(AppConfig.fromEnvironment(sys.env)).untilStopped()

  /** A local server on `port` (0 picks a free one) with the default settings. */
  def listen(database: Path, port: Int): Running =
    listen(AppConfig.local(database).copy(port = port))

  def listen(config: AppConfig): Running =
    val system = ActorSystem("vesper")
    val store =
      try Store.open(config.database, system.settings.config.getInt("vesper.store.reader-connections"))
      catch
        case failure: Exception =>
          system.terminate()
          throw failure
    try
      createTables(store)
      warnIfCallsDisabled(system, config)
      val route = new Wiring(config, store, system).route
      val bound = Await.result(bind(system, config, route), StopWait)
      system.log.info("Vesper listening on {}:{}", config.bindHost, bound.localAddress.getPort)
      new Running(system, bound.addToCoordinatedShutdown(StopWait)(using system), store)
    catch
      case failure: Exception =>
        release(system, store)
        throw failure

  private def createTables(store: Store): Unit =
    AccountTables.create(store)
    RoomTables.create(store)
    ContactTables.create(store)
    MessageTables.create(store)
    FileTables.create(store)
    DeletionTables.create(store)
    RoomTables.adoptLegacyCalls(store)
    store.optimize()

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
    private val hub = new RoomHub(spawn(RoomHub(), "room-hub"))
    private val messages = new Messages(store, rooms, hub.posted)
    private val disk = new FileDisk(FileDisk.directory(config.database))
    disk.sweepStaged()
    private val files = new Files(store, rooms, disk)
    private val deletions = new Deletions(store, rooms, files)
    private val limiter = new SignInLimiter(SignInLimiter.Defaults)
    private val rateLimits = new RateLimits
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
        new AccountRoutes(new Accounts(store, random), sessions, api, limiter, guards.clientAddress).route,
        new ContactRoutes(search, api, contacts, new Bookmarks(store, search), rateLimits.searches).route,
        new CallRoutes(api, calls, config.liveKit.credentials, presenceRef, system.log).route,
        new RoomRoutes(api, rooms, roster.participants).route,
        new MessageRoutes(api, messages, files, deletions, rateLimits.posts).route,
        new DeletionRoutes(api, deletions).route,
        new FileRoutes(api, files, disk, rateLimits.uploadBytes, hub.shared).route,
        new RoomSocket(
          api,
          new SocketServices(hub, rooms, calls, sessions, database, SessionCheckEvery),
          guards.webSocketOrigin,
        ).route,
      )

    private def staticRoute: Route =
      config.webDirectory match
        case Some(directory) => new StaticSite(directory, config.liveKit.browserUrl).route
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
        onDatabaseLogged("WAL checkpoint")(store.checkpoint())
      }(using system.dispatcher)
      ()

    private def onDatabaseLogged(task: String)(work: => Unit): Unit =
      Future(work)(using database).failed.foreach { failure =>
        system.log.warning("{} failed: {}", task, failure.toString)
      }(using system.dispatcher)

    private def spawn[A](behavior: Behavior[A], name: String): ActorRef[A] =
      new ClassicActorSystemOps(system).spawn(behavior, name, Props.empty)

  private def bind(system: ActorSystem, config: AppConfig, route: Route): Future[Http.ServerBinding] =
    Http(system).newServerAt(config.bindHost, config.port).bind(Route.toFunction(route)(using system))

  private def release(system: ActorSystem, store: Store): Unit =
    try
      system.terminate()
      Await.result(system.whenTerminated, StopWait)
    finally store.close()

  final class Running private[App] (system: ActorSystem, binding: Http.ServerBinding, store: Store):
    def port: Int = binding.localAddress.getPort

    def stop(): Unit = release(system, store)

    def untilStopped(): Unit =
      try Await.result(system.whenTerminated, Duration.Inf)
      finally store.close()
