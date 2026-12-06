package com.worxbend.vesper.file

import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import com.worxbend.vesper.UploadMode

import scala.concurrent.Future

/** Part URLs for the deployment's upload mode, and the proxy write. Presigned URLs are not logged. */
final class PartTargets(blobs: BlobStore, mode: UploadMode):
  def proxies: Boolean =
    mode == UploadMode.Proxy

  def urls(grant: SignGrant): Vector[PartTarget] =
    grant.numbers.map(number => PartTarget(number, target(grant.upload, number)))

  def write(slot: PartSlot, bytes: Source[ByteString, Any])(using Materializer): Future[String] =
    blobs.writePart(slot.upload, slot.number, slot.byteCount, bytes)

  private def target(upload: BlobUpload, number: Int): String =
    mode match
      case UploadMode.Proxy => proxyPath(upload.key, number)
      case UploadMode.Direct => blobs.presignPart(upload, number)

  private def proxyPath(key: String, number: Int): String =
    "/api/uploads/" + key + "/parts/" + number.toString

private[file] final case class PartTarget(number: Int, url: String)
