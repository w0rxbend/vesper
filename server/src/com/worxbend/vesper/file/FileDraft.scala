package com.worxbend.vesper.file

final case class FileDraft(
  target: UploadTarget,
  originalName: String,
  mediaType: String,
  byteSize: Long,
)
