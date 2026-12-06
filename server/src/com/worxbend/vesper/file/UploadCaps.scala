package com.worxbend.vesper.file

/**
 * Byte caps for one deployment. A zero file or quota cap means storage is the only limit.
 * `maxPartBytes` is the largest single part this deployment will accept.
 */
final case class UploadCaps(
  maxFileBytes: Long,
  accountQuotaBytes: Long,
  maxPartBytes: Long,
  idleMillis: Long,
)
