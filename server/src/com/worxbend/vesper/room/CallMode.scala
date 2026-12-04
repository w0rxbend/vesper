package com.worxbend.vesper.room

enum CallMode:
  case Idle, Ringing, Voice, Video

object CallMode:
  def parse(stored: String): CallMode =
    stored match
      case "idle" => Idle
      case "ringing" => Ringing
      case "voice" => Voice
      case "video" => Video
      case _ => throw IllegalStateException("Unknown call mode.")

  def text(mode: CallMode): String =
    mode match
      case Idle => "idle"
      case Ringing => "ringing"
      case Voice => "voice"
      case Video => "video"
