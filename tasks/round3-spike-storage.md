# Round 3 spike: object storage

Date: 2026-12-05. Program: `/tmp/vesper-s3-spike` (not in this repo). Exit code: 1.

OCI was not run. The environment had `AWS_PAGER` and no OCI, Oracle, S3, or tenancy variables. `~/.oci` was not read. No OCI bucket was created.

The 1 GiB Chromium upload was not run. The browser-style PUT below uses `java.net.http` with the same origin and preflight headers, not Chromium.

## Result

| Call | MinIO | OCI |
| --- | --- | --- |
| Create multipart upload | pass | not run |
| Upload one part | pass | not run |
| Complete multipart upload | pass | not run |
| Abort multipart upload | pass | not run |
| Presigned GET with `response-content-disposition` | pass | not run |
| Ranged GET | pass | not run |
| Lifecycle rule that aborts incomplete uploads | fail | not run |
| Browser-style PUT of a part, CORS preflight, exposed ETag | pass | not run |
| `PutBucketCors` | fail | not run |
| 1 GiB Chromium sha256 | not run | not run |

MinIO program exit is 1 because the lifecycle call failed. Cleanup of the spike bucket succeeded. The lifecycle expiry was not waited out.

## What passed on MinIO

Target: `http://127.0.0.1:19000`, region `us-east-1`, path-style, presign lifetime 300 seconds.

- Create, upload one small part, complete, read back the same bytes.
- Presigned GET is browser-executable, path-style, `X-Amz-Expires=300`, signs `response-content-disposition`, returns 200, `Content-Disposition` contains `attachment` and `note.txt`, body matches.
- Ranged GET: SDK `bytes=0-4` with `Content-Range`, and HTTP `Range` on a presigned GET returns 206 with the same prefix.
- Abort, then `ListParts` throws `NoSuchUpload`.
- Browser-style part PUT: signed headers are only `host`. Preflight OPTIONS to that URL with `Origin: http://localhost:5173`, `Access-Control-Request-Method: PUT`, and `Access-Control-Request-Headers: content-type` returns 204. Allow-Origin is that exact origin. Allow-Methods contains PUT. The PUT sends `Origin` and `Content-Type: application/octet-stream`, returns 200, an ETag, and `Access-Control-Expose-Headers` containing `etag`. Completing with that ETag and reading the object matches the bytes.

`S3Presigner.isBrowserExecutable()` is true only for a GET whose signed headers are empty or only `host`. The part PUT is not that. The spike treats a host-only signature as browser-usable, and the PUT above is what passed.

## What failed on MinIO

`PutBucketCors` returns 501 `NotImplemented`. The same 501 remains after the CRC32 header is removed, so this community build does not implement bucket CORS. The passing preflight used the server-wide list `MINIO_API_CORS_ALLOW_ORIGIN=http://localhost:5173`.

`PutBucketLifecycleConfiguration` for an abort-incomplete rule returns 400 `InvalidArgument`: the XML did not validate. The body was:

```xml
<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Rule>
    <ID>abort-incomplete-multipart</ID>
    <Filter><Prefix></Prefix></Filter>
    <Status>Enabled</Status>
    <AbortIncompleteMultipartUpload>
      <DaysAfterInitiation>2</DaysAfterInitiation>
    </AbortIncompleteMultipartUpload>
  </Rule>
</LifecycleConfiguration>
```

A prefix of `uploads/` failed the same way. The image binary has no server type `AbortIncompleteMultipartUpload` under its lifecycle package. The string exists on the embedded minio-go client. Upstream `internal/bucket/lifecycle/rule.go` still comments that field out and rejects a rule that has no other action. This run did not set `MINIO_API_STALE_UPLOADS_EXPIRY` and did not watch an upload expire. The binary does contain that variable name.

## SDK settings that worked

- `software.amazon.awssdk:s3:2.60.0` and `url-connection-client:2.60.0`. The S3 client is built with `UrlConnectionHttpClient`. The jars still pull Netty transitively. The client does not use it.
- `S3Configuration.pathStyleAccessEnabled(true)` only. Setting `forcePathStyle(true)` as well throws.
- Region `us-east-1`. Endpoint override for MinIO. Static credentials in the spike process only.
- `requestChecksumCalculation(WHEN_REQUIRED)` and `responseChecksumValidation(WHEN_REQUIRED)`, also set as `aws.requestChecksumCalculation` and `aws.responseChecksumValidation`. The execution attribute resolved to `WHEN_REQUIRED`.
- `WHEN_REQUIRED` still adds `x-amz-checksum-crc32` when the operation model says the checksum is required and names no algorithm. `HttpChecksumUtils.isHttpChecksumCalculationNeeded` returns true on that flag before it reads the mode, and the stage then defaults the algorithm to CRC32. This MinIO rejects that header. The spike clears that required flag when no algorithm was chosen, and sends `Content-MD5` of the body instead. `PutBucketCors` and `PutBucketLifecycleConfiguration` sent `content-md5` and no CRC32 header.
- `UploadPart` sent `x-amz-decoded-content-length` and no flexible checksum header. MinIO accepted the part.
- The presigner has no `WHEN_REQUIRED` knob. A custom `S3Configuration` turns checksum validation on unless the deprecated `checksumValidationEnabled(false)` is set. With that flag, the presigned GET stays browser-executable.

Compiled with `javac --release 17`. The machine has Temurin 25.0.5.1 and no JDK 17, so the run was on 25.

## Image

`docker.io/minio/minio` and anonymous `quay.io/minio/minio` could not be pulled. `dl.min.io` returned 410. The GitHub release that was checked had no binary assets.

Ran `cgr.dev/chainguard/minio@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589`. The binary reports `RELEASE.2026-11-23T00-10-37Z`. Published on `127.0.0.1:19000` only. This service is not in the repo compose file. The spike root password is only in `/tmp/vesper-s3-spike/compose.yml`.
