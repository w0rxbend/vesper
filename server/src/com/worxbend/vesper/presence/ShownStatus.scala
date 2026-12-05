package com.worxbend.vesper.presence

/** What other accounts see: the set status while the account is connected and visible, otherwise offline. */
enum ShownStatus:
  case Online, Idle, Dnd, Offline

object ShownStatus:
  def text(shown: ShownStatus): String =
    shown match
      case Online => "online"
      case Idle => "idle"
      case Dnd => "dnd"
      case Offline => "offline"
