package com.worxbend.vesper.file

import java.util.Locale

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.MediaType
import org.apache.pekko.http.scaladsl.model.MediaTypes

/** Which stored types the browser may render, and the type the download sends. */
object DownloadHeaders:
  def kind(mediaType: String): String =
    if isInline(mediaType) then Inline else Attachment

  def servedType(mediaType: String): String =
    if isInline(mediaType) then bare(mediaType) else FileSniff.OctetStream

  def bodyType(mediaType: String): ContentType =
    binary(servedType(mediaType)).toContentType

  private def isInline(mediaType: String): Boolean =
    InlineTypes.contains(bare(mediaType))

  private def binary(mediaType: String): MediaType.Binary =
    mediaType match
      case FileSniff.Png => MediaTypes.`image/png`
      case FileSniff.Jpeg => MediaTypes.`image/jpeg`
      case FileSniff.Gif => MediaTypes.`image/gif`
      case FileSniff.Webp => MediaTypes.`image/webp`
      case FileSniff.VideoMp4 => MediaTypes.`video/mp4`
      case FileSniff.VideoWebm => MediaTypes.`video/webm`
      case FileSniff.AudioMpeg => MediaTypes.`audio/mpeg`
      case FileSniff.AudioOgg => MediaTypes.`audio/ogg`
      case FileSniff.AudioMp4 => M4a
      case _ => MediaTypes.`application/octet-stream`

  private def bare(mediaType: String): String =
    val semi = mediaType.indexOf(';')
    val raw = if semi < 0 then mediaType else mediaType.take(semi)
    raw.trim.toLowerCase(Locale.ROOT)

  private val Inline: String = "inline"
  private val Attachment: String = "attachment"
  private val M4a: MediaType.Binary = MediaType.audio("mp4", MediaType.NotCompressible)
  private val InlineTypes: Set[String] = Set(
    FileSniff.Png,
    FileSniff.Jpeg,
    FileSniff.Gif,
    FileSniff.Webp,
    FileSniff.VideoMp4,
    FileSniff.VideoWebm,
    FileSniff.AudioMpeg,
    FileSniff.AudioOgg,
    FileSniff.AudioMp4,
  )
