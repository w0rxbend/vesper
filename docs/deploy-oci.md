# Deploy file storage on OCI Object Storage

Vesper can store message files in an Oracle Cloud Infrastructure (OCI) Object Storage bucket through the Amazon S3 Compatibility API. The browser never receives the storage keys. A presigned URL lives for 5 minutes and is the only storage URL sent to the browser. The server does not log that URL or the keys.

The live OCI check was not run. No OCI call was made for this document, on 2026-12-05 or after. The startup check below was exercised only against a local endpoint. Nothing here is a record of a passing OCI run. Do not treat the bucket, the endpoint, CORS, or the lifecycle rule as verified on OCI.

Local development stays on MinIO. See `docker-compose.yml` and `.env.example`. This MinIO image does not accept an S3 lifecycle rule or bucket CORS. That is a MinIO limit, not an OCI result.

## 1. Bucket

Create a private bucket in the region the server will use. Turn public access off. Versioning is not required. The bucket name is the value of `VESPER_S3_BUCKET`. Bucket names are unique inside the tenancy's Object Storage namespace, not across all of OCI.

The IAM user that owns the Customer Secret Key needs to read that bucket and to create, read, and delete objects in it, including multipart uploads. OCI uses IAM policies for this. It does not use object ACLs. Avatars stay on the server disk. Only message files use the bucket.

## 2. Customer Secret Key

The S3 Compatibility API does not use an OCI API signing key. It uses a Customer Secret Key for one IAM user.

1. Open the user menu, then User settings, then Customer secret keys.
2. Generate a key. Copy the secret when it is shown. OCI does not show it again.
3. Copy the access key from the list. It stays visible.

Put the pair only in the server environment. Do not commit it, do not put it in the web app, and do not log it. If `VESPER_STORAGE` is `disk`, or any `VESPER_S3_*` variable below is missing, the server does not open an S3 client and does not call OCI.

## 3. Namespace and region endpoint

The namespace is the Object Storage namespace of the tenancy. It is on the tenancy details page and on the bucket page. It is not the tenancy OCID and not a compartment name. The same namespace name is used in every region.

`VESPER_S3_REGION` is the region identifier, such as `us-ashburn-1`. Use the region where the bucket lives. Vesper sends that region on each request. Oracle documents that a client which cannot set the region is limited to the home region. Vesper can set it, so use the real identifier.

Vesper talks to the path-style endpoint. Oracle's current path-style form is:

```text
https://<namespace>.compat.objectstorage.<region>.oci.customer-oci.com
```

Set `VESPER_S3_PATH_STYLE=true`. The bucket name is then part of the path. The virtual-hosted host (`vhcompat`) was not used. An older `oraclecloud.com` host appears in the round 3 plan and was not called either.

## 4. CORS when upload mode is direct

Leave `VESPER_UPLOAD_MODE=proxy` until a live OCI check shows that a browser can PUT a part to a presigned URL. Proxy mode uploads through Vesper. The browser does not talk to OCI, so the bucket needs no CORS rule.

Direct mode gives the browser a presigned PUT. The bucket then needs a CORS rule for each origin in `VESPER_ORIGINS`:

| Field | Value |
| --- | --- |
| Allowed origins | The site origin, for example `https://vesper.example.com`. Not `*`. |
| Allowed methods | `PUT`, `GET`, and `HEAD` |
| Allowed headers | `content-type` |
| Exposed headers | `etag` |

`PUT` is the part upload. The browser reads the part `ETag` from the response, so that header must be exposed. `GET` and `HEAD` cover a presigned download that the page fetches itself. This rule was not applied to an OCI bucket.

## 5. Lifecycle rule

Add one lifecycle rule on the bucket: abort incomplete multipart uploads 2 days after they start. That is the second line behind the server sweeper, which aborts sessions idle for 24 hours. A prefix is optional. The rule applies to the whole bucket when the prefix is empty.

The rule was not applied to an OCI bucket. On local MinIO, `docker-compose.yml` sets `MINIO_API_STALE_UPLOADS_EXPIRY=48h` instead, because this image rejects the S3 lifecycle call.

## 6. Vesper settings

Set these in the server environment. `.env.example` lists the same names. A missing `VESPER_S3_*` value with `VESPER_STORAGE=s3` refuses startup and names that variable. The refusal happens before any network call.

```text
VESPER_STORAGE=s3
VESPER_S3_ENDPOINT=https://<namespace>.compat.objectstorage.<region>.oci.customer-oci.com
VESPER_S3_REGION=<region>
VESPER_S3_BUCKET=<bucket>
VESPER_S3_ACCESS_KEY=<customer secret access key>
VESPER_S3_SECRET_KEY=<customer secret>
VESPER_S3_PATH_STYLE=true
VESPER_UPLOAD_MODE=proxy
```

`VESPER_UPLOAD_MODE` is `proxy` or `direct`. `direct` requires `VESPER_STORAGE=s3`. Unset means `proxy`.

`VESPER_MAX_FILE_BYTES` and `VESPER_ACCOUNT_QUOTA_BYTES` default to `0`, which means no cap beyond what the bucket allows. `VESPER_UPLOAD_BUDGET_BYTES` defaults to 10 GiB per account per day. The session is charged its full declared size when it opens, so that default lets one 10 GiB upload start. `0` means no daily cap.

## 7. Startup self-check

When `VESPER_STORAGE=s3`, the server checks the bucket before it listens and before `--move-files` copies anything. It confirms the bucket exists, writes one byte at `vesper-startup-check/<random>`, reads that object's length back, and deletes it. The key is not a message file. A leftover object under that prefix means the process died between the write and the delete. It is safe to delete.

If the bucket is not reachable or not writable, startup throws and the process does not listen. The message names the bucket and the error class, for example `Bucket 'vesper' is not reachable or not writable (S3Exception 404).` A write that does not come back with the same length says `Bucket '<name>' did not store the startup probe.` Neither message contains the access key, the secret, or a presigned URL.

`VESPER_STORAGE=disk` does not run this check and does not call object storage.

The live OCI check was not run. This self-check was not pointed at an OCI endpoint.
