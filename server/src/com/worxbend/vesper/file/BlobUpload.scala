package com.worxbend.vesper.file

/** One multipart upload in storage. `uploadId` is the storage service's id, not the file id. */
final case class BlobUpload(key: String, uploadId: String)
