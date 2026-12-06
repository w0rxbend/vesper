package com.worxbend.vesper.file

import com.worxbend.vesper.room.RoomId

private[file] final case class OpenedUpload(id: String, partSize: Long, partCount: Int)

private[file] final case class ListedUpload(id: String, byteSize: Long, partSize: Long, parts: Vector[StoredPart])

private[file] final case class PartSlot(upload: BlobUpload, number: Int, byteCount: Long)

private[file] final case class SignGrant(upload: BlobUpload, numbers: Vector[Int])

private[file] final case class AttachedUpload(roomId: RoomId, stored: StoredFile)
