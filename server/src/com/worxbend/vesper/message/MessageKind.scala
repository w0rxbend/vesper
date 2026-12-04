package com.worxbend.vesper.message

enum MessageKind:
  case Text
  case CallStarted
  case CallEnded

object MessageKind:
  private val StoredText: String = "text"
  private val StoredCallStarted: String = "call_started"
  private val StoredCallEnded: String = "call_ended"

  def parse(stored: String): MessageKind =
    stored match
      case StoredText => Text
      case StoredCallStarted => CallStarted
      case StoredCallEnded => CallEnded
      case _ => throw IllegalStateException("Unknown message kind.")

  def text(kind: MessageKind): String =
    kind match
      case Text => StoredText
      case CallStarted => StoredCallStarted
      case CallEnded => StoredCallEnded
