# Object storage for files

Accepted on 2026-12-05. This supersedes the 25 MB size sentence in [ADR 0003](0003-attachment-bounds.md). The type rules in ADR 0003 stay: no HTML, no SVG, and no executables, by extension and by sniffed bytes. Evidence for the storage calls is `tasks/round3-spike-storage.md`. OCI was not called.

## Context

File bytes move to S3-compatible storage. Local runs use MinIO. Production is planned on OCI Object Storage through its S3 Compatibility API. The server owns multipart sessions. The browser never holds storage credentials. Avatars stay on the disk next to the database.

The spike ran AWS SDK for Java v2 `software.amazon.awssdk:s3:2.60.0` with the URL-connection HTTP client against community MinIO `RELEASE.2026-11-23T00-10-37Z` (`cgr.dev/chainguard/minio` at the digest in `docker-compose.yml`). Create, upload, complete, abort, a presigned GET with `response-content-disposition`, a ranged GET, and a browser-style part PUT all passed on that MinIO. `PutBucketCors` returned 501. `PutBucketLifecycleConfiguration` for an abort-incomplete rule returned 400. The 1 GiB Chromium upload was not run. No OCI variable was set.

## Decision

1. **Two stores behind one `BlobStore`.** `LocalDiskBlobStore` is the disk next to the database. `S3BlobStore` talks to S3-compatible storage. `message_files.storage` is `disk` or `s3`. `storage_key` names the object. The old 25 MB `CHECK` is gone. The remaining check is `byte_size >= 0`. Rows already on disk keep working until `MoveToStorage` copies them.
2. **One client shape.** URL-connection HTTP client, path-style only through `S3Configuration.pathStyleAccessEnabled`, a fixed region, and an endpoint override. `forcePathStyle` as well throws. Checksum calculation and response validation are `WHEN_REQUIRED`. The endpoint must be `http` or `https` and must not carry user info.
3. **Do not send the default CRC32 when a required checksum names no algorithm.** SDK 2.60 still adds `x-amz-checksum-crc32` for those calls under `WHEN_REQUIRED`. This MinIO rejects that header. `LegacyContentMd5` sends `Content-MD5` and clears the required flag. The presigner has no `WHEN_REQUIRED` control. Its configuration sets the deprecated `checksumValidationEnabled(false)`, or the presigned GET is not browser-executable.
4. **Upload mode defaults to `proxy`.** `direct` is allowed only when storage is `s3`. Local MinIO may use `direct`: the presigned part PUT passed, signed headers were only `host`, and the PUT response exposed `ETag`. OCI was not called, so production stays on `proxy` until the same calls pass on a real bucket. `docs/deploy-oci.md` says the same.
5. **The server owns the session.** `POST /api/uploads` checks membership, the extension blocklist, the optional file cap, the account quota, and the daily byte budget, then starts a multipart upload. Parts are signed or proxied. `POST /api/uploads/{id}/complete` checks the stored size, sniffs the first 4 KiB, and only then attaches the file to the caller's own text message. A refused type deletes the object and answers 415. Another account gets 403 on list, sign, complete, and abort. Sessions idle for 24 hours are aborted. Ten files per message stays.
6. **Quota replaces the fixed cap.** `VESPER_MAX_FILE_BYTES` and `VESPER_ACCOUNT_QUOTA_BYTES` default to `0`, which means no cap beyond storage. Storage itself rejects an object above 5 TiB. Part size is `max(8 MiB, ceil(size / 9,000))`. In `proxy` mode a part over 64 MiB is refused, so one proxied request stays bounded. `VESPER_UPLOAD_BUDGET_BYTES` defaults to 10 GiB per account per day and is counted when the session opens, as the full declared size. That default lets one 10 GiB session open. `0` means no daily cap. The budget is in memory and resets on restart. The one-request route `POST /api/rooms/{id}/messages/{id}/files` still refuses a body over 25 MB. The web client does not call that route. It uploads through the session API and slices the file. It does not put the bytes in IndexedDB.
7. **Downloads.** Membership is checked before any URL is built. In `direct` mode the response is `302` to a presigned GET that sets `response-content-disposition` and `response-content-type`. In `proxy` mode, and for disk files, the server streams the bytes with range support, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`. A storage response cannot take that sandbox header. Presigned URLs live for 5 minutes (`PartPlan.PresignSeconds`). They are the only storage URL sent to the browser. They are not written to the log. The AWS SDK loggers are WARN or ERROR so a DEBUG line cannot print a signed URL.
8. **Local MinIO cannot store bucket CORS or the S3 lifecycle rule.** `docker-compose.yml` sets `MINIO_API_CORS_ALLOW_ORIGIN` for the two local app origins and `MINIO_API_STALE_UPLOADS_EXPIRY=48h`. A later init must not treat `PutBucketCors` or `PutBucketLifecycleConfiguration` as success on this image.
9. **Inline types.** Sniffed png, jpeg, gif, and webp, plus mp4, webm, mp3, ogg, and m4a, use an inline disposition. Anything else, including a type that merely looks like HTML, is `application/octet-stream` and an attachment. The browser does not load an image over 8 MiB until the reader opens the card (`INLINE_IMAGE_MAX_BYTES`). There is no thumbnail object. The one-request path still sniffs the first 512 bytes. Session complete sniffs 4 KiB.
10. **CSP.** When an S3 endpoint is configured, the page policy adds that origin to `img-src`, `media-src`, and `connect-src`. The origin is the endpoint origin, not `*`. `Referrer-Policy: no-referrer` stays on every response.

## Alternatives considered

1. **Keep the 25 MB cap.** It made large video impossible and forced the whole file through one request. Rejected. The type rules did not need the cap.
2. **A separate search or malware service.** Not this decision. Full-text search is ADR 0010. ClamAV was not added.
3. **Netty as the S3 HTTP client.** The SDK pulls it in transitively. The client that runs is URL-connection. Rejected for the server client.
4. **`WHEN_SUPPORTED` checksums.** That sends CRC32 on more calls. This MinIO rejected the header. Rejected.
5. **`direct` as the production default.** The browser PUT passed on MinIO only. OCI was not called. Rejected. `proxy` remains the default.
6. **Calling OCI with a made-up bucket.** No OCI credentials were in the environment. Rejected.

## Consequences

1. ADR 0003's 25 MB sentence no longer bounds an upload session. The type rules still do.
2. A deployment that wants a cap sets `VESPER_MAX_FILE_BYTES` or `VESPER_ACCOUNT_QUOTA_BYTES`. The default daily budget stops a session whose declared size is over 10 GiB until the operator raises or clears it.
3. Local `direct` upload depends on the server-wide CORS origin, not on bucket CORS. The 2-day abort of incomplete uploads is the MinIO stale-upload setting, not a proven S3 lifecycle rule.
4. A presigned URL is a bearer for one object for 5 minutes. Sharing it shares the bytes until it expires. The membership check happens before the URL is issued, not on each use of the URL.
5. `isBrowserExecutable()` on a part PUT is false even when only `host` is signed. The check that passed is the preflight plus the PUT.
6. The 1 GiB Chromium transfer was not run. A browser can still disagree with the HTTP client the spike used.
7. Official `minio/minio` and anonymous `quay.io/minio/minio` were not pullable on this date. Compose uses the Chainguard image named above. Objects in that service live under the container's `/tmp` until a volume is added.
8. Startup with `VESPER_STORAGE=s3` writes and deletes `vesper-startup-check/<random>` before it listens. The failure names the bucket and the error class. It does not include the keys or a presigned URL.
