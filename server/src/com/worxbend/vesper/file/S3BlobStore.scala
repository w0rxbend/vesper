package com.worxbend.vesper.file

import java.io.IOException
import java.io.InputStream
import java.nio.file.OpenOption
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE
import java.nio.file.StandardOpenOption.TRUNCATE_EXISTING
import java.nio.file.StandardOpenOption.WRITE
import java.time.Duration
import java.util.UUID

import scala.annotation.tailrec

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.ResponseEntity
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.FileIO
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.stream.scaladsl.StreamConverters
import org.apache.pekko.util.ByteString

import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.UploadMode

import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration
import software.amazon.awssdk.core.exception.SdkException
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.SdkHttpClient
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.S3Configuration
import software.amazon.awssdk.services.s3.model.AbortMultipartUploadRequest
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest
import software.amazon.awssdk.services.s3.model.CompletedMultipartUpload
import software.amazon.awssdk.services.s3.model.CompletedPart
import software.amazon.awssdk.services.s3.model.CopyObjectRequest
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadRequest
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest
import software.amazon.awssdk.services.s3.model.GetObjectRequest
import software.amazon.awssdk.services.s3.model.HeadBucketRequest
import software.amazon.awssdk.services.s3.model.HeadObjectRequest
import software.amazon.awssdk.services.s3.model.ListPartsRequest
import software.amazon.awssdk.services.s3.model.ListPartsResponse
import software.amazon.awssdk.services.s3.model.Part
import software.amazon.awssdk.services.s3.model.PutObjectRequest
import software.amazon.awssdk.services.s3.model.S3Exception
import software.amazon.awssdk.services.s3.model.UploadPartRequest
import software.amazon.awssdk.services.s3.presigner.S3Presigner
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest
import software.amazon.awssdk.services.s3.presigner.model.UploadPartPresignRequest

import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.jdk.CollectionConverters.SeqHasAsJava
import scala.util.Failure
import scala.util.Success
import scala.util.Try

/** Message-file bytes in an S3-compatible bucket. Credentials stay in this class. */
final class S3BlobStore private (
  client: S3Client,
  presigner: S3Presigner,
  bucket: String,
  mode: UploadMode,
) extends BlobStore with ObjectArchive:
  def writeStaged(fileId: FileId, bytes: Source[ByteString, Any])(using Materializer): Future[IOResult] =
    val staged = java.nio.file.Files.createTempFile("vesper-s3-", ".part")
    given ExecutionContext = blockingContext
    bytes.runWith(FileIO.toPath(staged, WriteOptions)).transform(outcome => finishWrite(fileId, staged, outcome))

  def stagedSize(fileId: FileId): Long =
    io(head(stagingKey(fileId)).contentLength())

  def prefix(fileId: FileId): Array[Byte] =
    io(readPrefix(fileId))

  def publish(fileId: FileId): Unit =
    io {
      copy(stagingKey(fileId), storedKey(fileId))
      deleteKey(stagingKey(fileId))
    }

  def discard(fileId: FileId): Unit =
    io {
      deleteQuiet(stagingKey(fileId))
      deleteQuiet(storedKey(fileId))
    }

  def publishedEntity(fileId: FileId, contentType: ContentType, chunkBytes: Int): Option[ResponseEntity] =
    try Some(HttpEntity(contentType, head(storedKey(fileId)).contentLength(), storedSource(fileId, chunkBytes)))
    catch
      case failure: SdkException if isMissing(failure) => None
      case failure: SdkException => throw asIo(failure)

  def storageKind: String = "s3"

  def placedKey(fileId: FileId): String = fileId.text

  def beginUpload(key: String): String =
    io(uploadId(key))

  def writePart(
    upload: BlobUpload,
    number: Int,
    byteCount: Long,
    bytes: Source[ByteString, Any],
  )(using Materializer): Future[String] =
    val staged = java.nio.file.Files.createTempFile("vesper-s3-", ".part")
    given ExecutionContext = blockingContext
    val written = bytes.runWith(FileIO.toPath(staged, WriteOptions))
    written.transform(outcome => finishPart(upload, number, byteCount, staged, outcome))

  def listParts(upload: BlobUpload): Vector[StoredPart] =
    try readParts(upload, None, Vector.empty)
    catch
      case failure: SdkException if isNoSuchUpload(failure) => Vector.empty
      case failure: SdkException => throw asIo(failure)

  def completeUpload(upload: BlobUpload, parts: Vector[StoredPart]): Unit =
    try completeParts(upload, parts)
    catch
      case failure: SdkException if isNoSuchUpload(failure) && objectBytes(upload.key).nonEmpty => ()
      case failure: SdkException => throw asIo(failure)

  def abortUpload(upload: BlobUpload): Unit =
    try abortParts(upload)
    catch
      case failure: SdkException if isNoSuchUpload(failure) => ()
      case failure: SdkException => throw asIo(failure)
    deleteQuiet(upload.key)

  def objectSize(key: String): Long =
    objectBytes(key).getOrElse(throw new IOException("Object is missing."))

  def objectBytes(key: String): Option[Long] =
    try Some(head(key).contentLength())
    catch
      case failure: SdkException if isMissing(failure) => None
      case failure: SdkException => throw asIo(failure)

  def objectLeading(key: String, byteCount: Int): Array[Byte] =
    io(readLeading(key, byteCount))

  def deleteObject(key: String): Unit =
    io(deleteQuiet(key))

  def putFromPath(key: String, path: Path): Unit =
    io(putFile(key, path))

  def objectSha256(key: String): String =
    io(hashStored(key))

  private def hashStored(key: String): String =
    val body = client.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build())
    try Digests.sha256(body)
    finally body.close()

  def presignPart(upload: BlobUpload, number: Int): String =
    try signedPartUrl(upload, number)
    catch case failure: SdkException => throw new IOException(failure.getClass.getSimpleName)

  def presignGet(key: String, disposition: String, contentType: String): Option[String] =
    mode match
      case UploadMode.Proxy => None
      case UploadMode.Direct => Some(signedGet(key, disposition, contentType))

  override def close(): Unit =
    try presigner.close()
    finally client.close()

  private def uploadId(key: String): String =
    val request = CreateMultipartUploadRequest.builder().bucket(bucket).key(key).build()
    val created = Option(client.createMultipartUpload(request).uploadId()).filter(_.nonEmpty)
    created.getOrElse(throw new IOException("Multipart upload id is missing."))

  private def finishPart(
    upload: BlobUpload,
    number: Int,
    byteCount: Long,
    staged: Path,
    outcome: Try[IOResult],
  ): Try[String] =
    try partOutcome(upload, number, byteCount, staged, outcome)
    catch case failure: SdkException => Failure(asIo(failure))
    finally java.nio.file.Files.deleteIfExists(staged)

  private def partOutcome(
    upload: BlobUpload,
    number: Int,
    byteCount: Long,
    staged: Path,
    outcome: Try[IOResult],
  ): Try[String] =
    outcome match
      case Success(written) if written.wasSuccessful && java.nio.file.Files.size(staged) == byteCount =>
        Success(putPart(upload, number, staged))
      case Success(written) if written.wasSuccessful => Failure(shortPart(staged, byteCount))
      case Success(written) => failedPart(written)
      case Failure(failure) => Failure(failure)

  private def putPart(upload: BlobUpload, number: Int, path: Path): String =
    val request = UploadPartRequest.builder()
      .bucket(bucket)
      .key(upload.key)
      .uploadId(upload.uploadId)
      .partNumber(Int.box(number))
      .build()
    val etag = client.uploadPart(request, RequestBody.fromFile(path)).eTag()
    Option(etag).filter(_.nonEmpty).getOrElse(throw new IOException("Upload part returned no etag."))

  private def shortPart(path: Path, byteCount: Long): IOException =
    new IOException("Part was " + java.nio.file.Files.size(path) + " bytes, not " + byteCount + ".")

  private def failedPart(written: IOResult): Try[String] =
    written.status match
      case Failure(failure) => Failure(failure)
      case Success(_) => Failure(new IOException("Part write failed."))

  @tailrec
  private def readParts(upload: BlobUpload, marker: Option[Int], loaded: Vector[StoredPart]): Vector[StoredPart] =
    val page = listPage(upload, marker)
    val all = loaded ++ partsOf(page)
    nextMarker(page) match
      case Some(next) => readParts(upload, Some(next), all)
      case None => all

  private def listPage(upload: BlobUpload, marker: Option[Int]): ListPartsResponse =
    val builder = ListPartsRequest.builder().bucket(bucket).key(upload.key).uploadId(upload.uploadId)
    val request = marker match
      case Some(value) => builder.partNumberMarker(Int.box(value)).build()
      case None => builder.build()
    client.listParts(request)

  private def nextMarker(page: ListPartsResponse): Option[Int] =
    if java.lang.Boolean.TRUE.equals(page.isTruncated) then Option(page.nextPartNumberMarker()).map(_.intValue)
    else None

  private def partsOf(page: ListPartsResponse): Vector[StoredPart] =
    if !page.hasParts() then Vector.empty
    else page.parts().asScala.iterator.flatMap(storedPart).toVector

  private def storedPart(part: Part): Option[StoredPart] =
    (Option(part.partNumber()), Option(part.size()), Option(part.eTag())) match
      case (Some(number), Some(size), Some(tag)) => Some(StoredPart(number.intValue, size.longValue, tag))
      case _ => None

  private def completeParts(upload: BlobUpload, parts: Vector[StoredPart]): Unit =
    val body = CompletedMultipartUpload.builder().parts(parts.map(completedPart).asJava).build()
    val request = CompleteMultipartUploadRequest.builder()
      .bucket(bucket)
      .key(upload.key)
      .uploadId(upload.uploadId)
      .multipartUpload(body)
      .build()
    client.completeMultipartUpload(request)
    ()

  private def completedPart(part: StoredPart): CompletedPart =
    CompletedPart.builder().partNumber(Int.box(part.number)).eTag(part.etag).build()

  private def abortParts(upload: BlobUpload): Unit =
    val request = AbortMultipartUploadRequest.builder()
      .bucket(bucket)
      .key(upload.key)
      .uploadId(upload.uploadId)
      .build()
    client.abortMultipartUpload(request)
    ()

  private def readLeading(key: String, byteCount: Int): Array[Byte] =
    if byteCount <= 0 then Array.empty
    else
      val range = "bytes=0-" + (byteCount - 1).toString
      val request = GetObjectRequest.builder().bucket(bucket).key(key).range(range).build()
      val body = client.getObject(request)
      try body.readNBytes(byteCount)
      finally body.close()

  private def signedPartUrl(upload: BlobUpload, number: Int): String =
    presigner.presignUploadPart(presignRequest(upload, number)).url().toExternalForm

  private def signedGet(key: String, disposition: String, contentType: String): String =
    try presigner.presignGetObject(getPresign(key, disposition, contentType)).url().toExternalForm
    catch case failure: SdkException => throw new IOException(failure.getClass.getSimpleName)

  private def getPresign(key: String, disposition: String, contentType: String): GetObjectPresignRequest =
    GetObjectPresignRequest.builder()
      .signatureDuration(Duration.ofSeconds(PartPlan.PresignSeconds))
      .getObjectRequest(getRequest(key, disposition, contentType))
      .build()

  private def getRequest(key: String, disposition: String, contentType: String): GetObjectRequest =
    GetObjectRequest.builder()
      .bucket(bucket)
      .key(key)
      .responseContentDisposition(disposition)
      .responseContentType(contentType)
      .build()

  private def presignRequest(upload: BlobUpload, number: Int): UploadPartPresignRequest =
    UploadPartPresignRequest.builder()
      .signatureDuration(Duration.ofSeconds(PartPlan.PresignSeconds))
      .uploadPartRequest(partRequest(upload, number))
      .build()

  private def partRequest(upload: BlobUpload, number: Int): UploadPartRequest =
    UploadPartRequest.builder()
      .bucket(bucket)
      .key(upload.key)
      .uploadId(upload.uploadId)
      .partNumber(Int.box(number))
      .build()

  private def isNoSuchUpload(failure: SdkException): Boolean =
    failure match
      case missing: S3Exception =>
        missing.statusCode() == 404 && noSuchUpload(missing)
      case _ => false

  private def noSuchUpload(missing: S3Exception): Boolean =
    Option(missing.awsErrorDetails()).exists(details => details.errorCode() == "NoSuchUpload")

  private def finishWrite(fileId: FileId, staged: Path, outcome: Try[IOResult]): Try[IOResult] =
    try
      outcome match
        case Success(written) if written.wasSuccessful =>
          putFile(stagingKey(fileId), staged)
          Success(written)
        case other => other
    catch case failure: SdkException => Failure(asIo(failure))
    finally java.nio.file.Files.deleteIfExists(staged)

  private def putFile(key: String, path: Path): Unit =
    val request = PutObjectRequest.builder().bucket(bucket).key(key).build()
    client.putObject(request, RequestBody.fromFile(path))
    ()

  private def readPrefix(fileId: FileId): Array[Byte] =
    val request = GetObjectRequest.builder().bucket(bucket).key(stagingKey(fileId)).range(PrefixRange).build()
    val body = client.getObject(request)
    try body.readNBytes(PrefixBytes)
    finally body.close()

  private def storedSource(fileId: FileId, chunkBytes: Int): Source[ByteString, Future[IOResult]] =
    StreamConverters.fromInputStream(() => openStored(fileId), chunkBytes)

  private def openStored(fileId: FileId): InputStream =
    client.getObject(GetObjectRequest.builder().bucket(bucket).key(storedKey(fileId)).build())

  private def head(key: String): software.amazon.awssdk.services.s3.model.HeadObjectResponse =
    client.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build())

  private def copy(sourceKey: String, destinationKey: String): Unit =
    val request = CopyObjectRequest.builder()
      .sourceBucket(bucket)
      .sourceKey(sourceKey)
      .destinationBucket(bucket)
      .destinationKey(destinationKey)
      .build()
    client.copyObject(request)
    ()

  private def deleteQuiet(key: String): Unit =
    try deleteKey(key)
    catch case failure: SdkException if isMissing(failure) => ()

  private def deleteKey(key: String): Unit =
    client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build())
    ()

  private def isMissing(failure: SdkException): Boolean =
    S3BlobStore.isMissingObject(failure)

  private def io[A](work: => A): A =
    try work
    catch case failure: SdkException => throw asIo(failure)

  private def asIo(failure: SdkException): IOException =
    new IOException(failure.getClass.getSimpleName, failure)

  private def stagingKey(fileId: FileId): String = fileId.text + PartSuffix

  private def storedKey(fileId: FileId): String = fileId.text

  private def blockingContext(using materializer: Materializer): ExecutionContext =
    materializer.system.dispatchers.lookup(BlockingDispatcher)

  private val PartSuffix: String = ".part"
  private val PrefixBytes: Int = 512
  private val PrefixRange: String = "bytes=0-" + (PrefixBytes - 1)
  private val WriteOptions: Set[OpenOption] = Set(CREATE, WRITE, TRUNCATE_EXISTING)
  private val BlockingDispatcher: String = "pekko.stream.materializer.blocking-io-dispatcher"

object S3BlobStore:
  private val ConnectTimeout: Duration = Duration.ofSeconds(5)
  private val ReadTimeout: Duration = Duration.ofSeconds(30)
  private val ProbePrefix: String = "vesper-startup-check/"
  private val ProbeBytes: Array[Byte] = Array(0)

  def open(settings: S3Settings, mode: UploadMode): S3BlobStore =
    val client = openClient(settings)
    try openChecked(client, settings, mode)
    catch
      case failure: Exception =>
        client.close()
        throw failure

  private def openChecked(client: S3Client, settings: S3Settings, mode: UploadMode): S3BlobStore =
    requireWritable(client, settings.bucket)
    new S3BlobStore(client, openPresigner(settings), settings.bucket, mode)

  /** A failed start names the bucket and leaves both keys out of the message. */
  private def requireWritable(client: S3Client, bucket: String): Unit =
    try
      headBucket(client, bucket)
      putAndRemove(client, bucket, probeKey())
    catch case failure: SdkException => throw refused(bucket, failure)

  private def headBucket(client: S3Client, bucket: String): Unit =
    client.headBucket(HeadBucketRequest.builder().bucket(bucket).build())
    ()

  private def putAndRemove(client: S3Client, bucket: String, key: String): Unit =
    try
      putProbe(client, bucket, key)
      confirmProbe(client, bucket, key)
    finally removeProbe(client, bucket, key)

  private def putProbe(client: S3Client, bucket: String, key: String): Unit =
    val request = PutObjectRequest.builder().bucket(bucket).key(key).build()
    client.putObject(request, RequestBody.fromBytes(ProbeBytes))
    ()

  private def confirmProbe(client: S3Client, bucket: String, key: String): Unit =
    val request = HeadObjectRequest.builder().bucket(bucket).key(key).build()
    val stored = Option(client.headObject(request).contentLength()).map(_.longValue()).getOrElse(-1L)
    if stored != ProbeBytes.length.toLong then refuseStored(bucket)

  private def refuseStored(bucket: String): Nothing =
    throw new IOException(s"Bucket '$bucket' did not store the startup probe.")

  private def removeProbe(client: S3Client, bucket: String, key: String): Unit =
    try
      client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build())
      ()
    catch case failure: SdkException if isMissingObject(failure) => ()

  private def probeKey(): String =
    ProbePrefix + UUID.randomUUID().toString

  private def refused(bucket: String, failure: SdkException): IOException =
    new IOException(s"Bucket '$bucket' is not reachable or not writable (${failureDetail(failure)}).")

  private def failureDetail(failure: SdkException): String =
    failure match
      case denied: S3Exception => s"${denied.getClass.getSimpleName} ${denied.statusCode()}"
      case other => other.getClass.getSimpleName + rootName(other)

  private def rootName(failure: Throwable): String =
    rootOf(failure) match
      case `failure` => ""
      case root => " " + root.getClass.getSimpleName

  private def rootOf(failure: Throwable): Throwable =
    Option(failure.getCause) match
      case Some(cause) if cause ne failure => rootOf(cause)
      case _ => failure

  private def isMissingObject(failure: SdkException): Boolean =
    failure match
      case missing: S3Exception => missing.statusCode() == 404
      case _ => false

  /** Same client the server uses. Tests create the bucket with it; the secret stays in the client. */
  private[vesper] def openClient(settings: S3Settings): S3Client =
    applyChecksumMode()
    S3Client.builder()
      .endpointOverride(settings.endpoint)
      .region(Region.of(settings.region))
      .credentialsProvider(credentials(settings))
      .serviceConfiguration(pathStyle(settings))
      .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
      .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
      .httpClient(urlConnection())
      .overrideConfiguration(interceptors())
      .build()

  private def applyChecksumMode(): Unit =
    System.setProperty("aws.requestChecksumCalculation", RequestChecksumCalculation.WHEN_REQUIRED.name())
    System.setProperty("aws.responseChecksumValidation", ResponseChecksumValidation.WHEN_REQUIRED.name())

  private def credentials(settings: S3Settings): StaticCredentialsProvider =
    StaticCredentialsProvider.create(AwsBasicCredentials.create(settings.accessKey, settings.secretKey))

  private def pathStyle(settings: S3Settings): S3Configuration =
    S3Configuration.builder().pathStyleAccessEnabled(java.lang.Boolean.valueOf(settings.pathStyle)).build()

  /**
   * The presigner has no WHEN_REQUIRED checksum mode. Leaving validation on signs a header
   * a browser cannot send. The setter is deprecated and still the supported switch.
   */
  @annotation.nowarn("cat=deprecation")
  private def openPresigner(settings: S3Settings): S3Presigner =
    S3Presigner.builder()
      .endpointOverride(settings.endpoint)
      .region(Region.of(settings.region))
      .credentialsProvider(credentials(settings))
      .serviceConfiguration(presignConfiguration(settings))
      .build()

  @annotation.nowarn("cat=deprecation")
  private def presignConfiguration(settings: S3Settings): S3Configuration =
    S3Configuration.builder()
      .pathStyleAccessEnabled(java.lang.Boolean.valueOf(settings.pathStyle))
      .checksumValidationEnabled(java.lang.Boolean.FALSE)
      .build()

  private def urlConnection(): SdkHttpClient =
    UrlConnectionHttpClient.builder().connectionTimeout(ConnectTimeout).socketTimeout(ReadTimeout).build()

  private def interceptors(): ClientOverrideConfiguration =
    ClientOverrideConfiguration.builder().addExecutionInterceptor(new LegacyContentMd5()).build()
