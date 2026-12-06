package com.worxbend.vesper.file

import java.io.IOException
import java.io.UncheckedIOException

import software.amazon.awssdk.checksums.spi.ChecksumAlgorithm
import software.amazon.awssdk.core.checksums.ChecksumSpecs
import software.amazon.awssdk.core.interceptor.Context
import software.amazon.awssdk.core.interceptor.ExecutionAttributes
import software.amazon.awssdk.core.interceptor.ExecutionInterceptor
import software.amazon.awssdk.core.interceptor.SdkExecutionAttribute
import software.amazon.awssdk.core.interceptor.SdkInternalExecutionAttribute
import software.amazon.awssdk.core.interceptor.`trait`.HttpChecksum
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.SdkHttpRequest
import software.amazon.awssdk.utils.Md5Utils

/**
 * MinIO rejects the CRC32 header the SDK adds when an operation says a checksum is required
 * but names no algorithm. WHEN_REQUIRED still sets that flag. Send Content-MD5 and clear it.
 */
private[file] final class LegacyContentMd5 extends ExecutionInterceptor:
  override def modifyHttpRequest(
    context: Context.ModifyHttpRequest,
    attributes: ExecutionAttributes,
  ): SdkHttpRequest =
    val request = withContentMd5(context, attributes)
    clearRequiredChecksum(attributes)
    request

  private def withContentMd5(context: Context.ModifyHttpRequest, attributes: ExecutionAttributes): SdkHttpRequest =
    val request = context.httpRequest()
    if !needsLegacyMd5(attributes) || request.firstMatchingHeader("Content-MD5").isPresent then request
    else if context.asyncRequestBody().isPresent then asyncChecksum()
    else signIfPresent(request, context.requestBody())

  private def asyncChecksum(): Nothing =
    throw IllegalStateException("checksum required on async body")

  private def signIfPresent(request: SdkHttpRequest, body: java.util.Optional[RequestBody]): SdkHttpRequest =
    if body.isEmpty then request else signedMd5(request, body.orElseThrow())

  private def needsLegacyMd5(attributes: ExecutionAttributes): Boolean =
    checksumOf(attributes).exists(checksum => checksum.isRequestChecksumRequired && algorithmMissing(checksum))

  private def algorithmMissing(checksum: HttpChecksum): Boolean =
    Option(checksum.requestAlgorithm()).isEmpty

  private def clearRequiredChecksum(attributes: ExecutionAttributes): Unit =
    checksumOf(attributes) match
      case Some(checksum) if checksum.isRequestChecksumRequired && algorithmMissing(checksum) =>
        attributes.putAttribute(SdkInternalExecutionAttribute.HTTP_CHECKSUM, optionalChecksum(checksum))
        clearSpecs(attributes)
      case _ => ()

  private def clearSpecs(attributes: ExecutionAttributes): Unit =
    Option(attributes.getAttribute(SdkExecutionAttribute.RESOLVED_CHECKSUM_SPECS)) match
      case Some(specs) if specs.isRequestChecksumRequired && Option(specs.algorithmV2()).isEmpty =>
        attributes.putAttribute(SdkExecutionAttribute.RESOLVED_CHECKSUM_SPECS, optionalSpecs(specs))
      case _ => ()

  private def optionalSpecs(specs: ChecksumSpecs): ChecksumSpecs =
    specs.toBuilder().isRequestChecksumRequired(false).build()

  private def optionalChecksum(checksum: HttpChecksum): HttpChecksum =
    val builder = HttpChecksum.builder().requestChecksumRequired(false).isRequestStreaming(checksum.isRequestStreaming)
    copyMode(builder, checksum)
    copyAlgorithms(builder, checksum)
    builder.build()

  private def copyMode(builder: HttpChecksum.Builder, checksum: HttpChecksum): Unit =
    Option(checksum.requestValidationMode()).foreach(mode => builder.requestValidationMode(mode))
    Option(checksum.requestAlgorithmHeader()).foreach(header => builder.requestAlgorithmHeader(header))

  private def copyAlgorithms(builder: HttpChecksum.Builder, checksum: HttpChecksum): Unit =
    Option(checksum.responseAlgorithmsV2()).filterNot(_.isEmpty).foreach { listed =>
      val copied = listed.toArray(new Array[ChecksumAlgorithm](listed.size()))
      builder.responseAlgorithmsV2(copied*)
    }

  private def checksumOf(attributes: ExecutionAttributes): Option[HttpChecksum] =
    Option(attributes.getAttribute(SdkInternalExecutionAttribute.HTTP_CHECKSUM))

  private def signedMd5(request: SdkHttpRequest, body: RequestBody): SdkHttpRequest =
    val stream = body.contentStreamProvider().newStream()
    try
      val md5 = Md5Utils.md5AsBase64(stream)
      request.toBuilder().putHeader("Content-MD5", md5).build()
    catch case failure: IOException => throw new UncheckedIOException(failure)
    finally stream.close()
