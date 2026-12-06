package com.worxbend.vesper.message

import java.util.UUID
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.entity
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.parameterMap
import org.apache.pekko.http.scaladsl.server.Directives.pathEnd
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route
import com.worxbend.vesper.ApiError
import com.worxbend.vesper.Sql
import com.worxbend.vesper.account.Account
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.TokenBucket
import com.worxbend.vesper.file.AttachedFile
import com.worxbend.vesper.file.FileJson
import com.worxbend.vesper.file.Files
import com.worxbend.vesper.room.RoomId

final class MessageRoutes(
  api: ApiSupport,
  messages: Messages,
  files: Files,
  deletions: Deletions,
  postBudget: TokenBucket,
):
  def route: Route =
    pathPrefix("api"):
      pathPrefix("rooms"):
        pathPrefix(PathMatchers.JavaUUID): roomId =>
          pathPrefix("messages"):
            concat(postMessage(roomId), listMessages(roomId))

  private def postMessage(roomId: UUID): Route =
    pathEnd:
      post:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(posted(account.id, roomId, rawJson))

  private def listMessages(roomId: UUID): Route =
    pathEnd:
      get:
        api.withSession: account =>
          parameterMap: params =>
            api.completeOnDatabase(listed(account.id, roomId, params))

  private def posted(accountId: AccountId, roomId: UUID, rawJson: String): HttpResponse =
    if !postBudget.tryTake(accountId.text, 1L, System.currentTimeMillis()) then RateLimits.limited
    else
      readPost(rawJson) match
        case Left(refusal) => refusalResponse(refusal)
        case Right(fields) => toResponse(postText(accountId, roomId, fields).map(messageBody))

  // `before` pages back, newest first. `after` is the delta, oldest first.
  // `around` is the anchor with 25 on each side, newest first. One cursor only.
  private def listed(accountId: AccountId, roomId: UUID, params: Map[String, String]): HttpResponse =
    (params.get("before"), params.get("after"), params.get("around")) match
      case (None, None, None) => pageResponse(accountId, roomId, None)
      case (Some(before), None, None) => beforeListed(accountId, roomId, before)
      case (None, Some(after), None) => afterListed(accountId, roomId, after)
      case (None, None, Some(around)) => aroundListed(accountId, roomId, around)
      case _ => refusalResponse(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))

  private def beforeListed(accountId: AccountId, roomId: UUID, before: String): HttpResponse =
    MessageFields.messageId(before) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(messageId) => pageResponse(accountId, roomId, Some(messageId))

  private def afterListed(accountId: AccountId, roomId: UUID, after: String): HttpResponse =
    MessageFields.messageId(after) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(messageId) => deltaResponse(accountId, roomId, messageId)

  private def aroundListed(accountId: AccountId, roomId: UUID, around: String): HttpResponse =
    MessageFields.messageId(around) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(messageId) => aroundResponse(accountId, roomId, messageId)

  private def postText(accountId: AccountId, roomId: UUID, fields: PostFields): Either[MessageRefusal, Message] =
    messages.post(new TextPost(newId(), RoomId(roomId.toString), accountId, fields.body, fields.clientMessageId))

  private def pageResponse(
    accountId: AccountId,
    roomId: UUID,
    before: Option[MessageId],
  ): HttpResponse =
    val room = RoomId(roomId.toString)
    messages.page(accountId, room, before)((sql, page) => pageBody(sql, accountId, room, page)) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(body) => ok(body.render())

  private def deltaResponse(accountId: AccountId, roomId: UUID, after: MessageId): HttpResponse =
    val room = RoomId(roomId.toString)
    messages.since(accountId, room, after)((sql, page) => pageBody(sql, accountId, room, page)) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(delta) =>
        val body = delta.page
        body("hasMore") = delta.hasMore
        body("deletedIds") = ujson.Arr.from(delta.deletedIds.map(id => ujson.Str(id.text)))
        ok(body.render())

  private def aroundResponse(accountId: AccountId, roomId: UUID, messageId: MessageId): HttpResponse =
    val room = RoomId(roomId.toString)
    messages.around(accountId, room, messageId)((sql, page) => pageBody(sql, accountId, room, page)) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(window) =>
        val body = window.page
        body("hasOlder") = window.hasOlder
        body("hasNewer") = window.hasNewer
        ok(body.render())

  private def readPost(rawJson: String): Either[MessageRefusal, PostFields] =
    JsonBody.fields(rawJson).left.map(fromAccount).flatMap(postFields)

  private def postFields(obj: ujson.Obj): Either[MessageRefusal, PostFields] =
    for
      body <- field(obj, "body")
      clientId <- field(obj, "clientMessageId")
      validBody <- MessageFields.body(body)
      validClient <- MessageFields.clientMessageId(clientId)
    yield new PostFields(validBody, validClient)

  private def field(obj: ujson.Obj, name: String): Either[MessageRefusal, String] =
    JsonBody.text(obj, name).left.map(fromAccount)

  private def fromAccount(refusal: AccountRefusal): MessageRefusal =
    refusal match
      case AccountRefusal.Invalid(message) => MessageRefusal.Invalid(message)
      case AccountRefusal.Conflict(_) => unexpectedAccountRefusal()
      case AccountRefusal.Denied => unexpectedAccountRefusal()
      case AccountRefusal.Unauthenticated => unexpectedAccountRefusal()
      case AccountRefusal.Limited => unexpectedAccountRefusal()

  private def unexpectedAccountRefusal(): Nothing =
    throw IllegalStateException("Account refusal was not a JSON validation failure.")

  private def toResponse(stored: Either[MessageRefusal, String]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(body) => ok(body)

  private def refusalResponse(refusal: MessageRefusal): HttpResponse =
    refusal match
      case MessageRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case MessageRefusal.Conflict(message) =>
        ApiError.response(StatusCodes.Conflict, "conflict", message)
      case MessageRefusal.Denied =>
        ApiError.response(StatusCodes.Forbidden, "denied", MessageRefusal.DeniedMessage)

  private def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))

  private def messageBody(message: Message): String =
    messageNode(message, Vector.empty, None).render()

  private def pageBody(sql: Sql, accountId: AccountId, roomId: RoomId, page: Vector[Message]): ujson.Obj =
    val attached = files.attachedTo(sql, page.map(_.id))
    val marks = deletions.visible(sql, accountId, roomId, page.map(_.id))
    val rendered = page.map(message => messageNode(message, filesFor(attached, message.id), markFor(marks, message.id)))
    ujson.Obj("messages" -> ujson.Arr(rendered*))

  private def markFor(marks: Vector[DeletionRequest], messageId: MessageId): Option[DeletionRequest] =
    marks.find(_.messageId == messageId)

  private def filesFor(attached: Vector[AttachedFile], messageId: MessageId): Vector[FileJson] =
    attached.collect:
      case file if file.messageId == messageId =>
        FileJson(file.id.text, file.originalName, file.mediaType, file.byteSize)

  private def messageNode(message: Message, attached: Vector[FileJson], deletion: Option[DeletionRequest]): ujson.Obj =
    val rendered = ujson.Obj(
      "id" -> message.id.text,
      "roomId" -> message.roomId.text,
      "authorId" -> message.authorId.text,
      "body" -> message.body,
      "clientMessageId" -> message.clientMessageId.text,
      "kind" -> MessageKind.text(message.kind),
      "createdAt" -> message.createdAt.toDouble,
      "files" -> fileNodes(attached),
    )
    deletion.foreach(request => rendered.obj("deletionRequest") = deletionNode(request))
    rendered

  private def fileNodes(attached: Vector[FileJson]): ujson.Arr =
    ujson.Arr(attached.map(fileNode)*)

  private def fileNode(file: FileJson): ujson.Obj =
    ujson.Obj(
      "id" -> file.id,
      "originalName" -> file.originalName,
      "mediaType" -> file.mediaType,
      "byteSize" -> file.byteSize.toDouble,
    )

  private def deletionNode(request: DeletionRequest): ujson.Obj =
    ujson.Obj("id" -> request.id, "requesterId" -> request.requesterId.text)

  private def newId(): MessageId =
    MessageId(UUID.randomUUID().toString)

  private final class PostFields(val body: String, val clientMessageId: ClientMessageId)
