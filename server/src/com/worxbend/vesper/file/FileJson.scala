package com.worxbend.vesper.file

import upickle.default.ReadWriter

final case class FileJson(id: String, originalName: String, mediaType: String, byteSize: Long) derives ReadWriter
