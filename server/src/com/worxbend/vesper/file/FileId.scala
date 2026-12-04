package com.worxbend.vesper.file

opaque type FileId = String

object FileId:
  def apply(raw: String): FileId = raw

  extension (id: FileId) def text: String = id
