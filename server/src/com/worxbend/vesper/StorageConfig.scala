package com.worxbend.vesper

/** Where message-file bytes are stored, and which upload path the deployment uses. */
enum StorageConfig:
  case Disk(uploadMode: UploadMode)
  case S3(settings: S3Settings, uploadMode: UploadMode)
