package com.worxbend.vesper

import java.net.URI

/** How to reach one S3-compatible bucket. The printed form leaves both credentials out. */
final case class S3Settings(
  endpoint: URI,
  region: String,
  bucket: String,
  accessKey: String,
  secretKey: String,
  pathStyle: Boolean,
):
  override def toString: String =
    s"S3Settings(endpoint=$endpoint, region=$region, bucket=$bucket, pathStyle=$pathStyle)"
