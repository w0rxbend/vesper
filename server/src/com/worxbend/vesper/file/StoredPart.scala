package com.worxbend.vesper.file

/** A part the storage service already has. The etag is what complete must send back. */
final case class StoredPart(number: Int, byteCount: Long, etag: String)
