package com.worxbend.vesper.account

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.HexFormat

object TokenHash:
  def of(rawToken: String): String =
    val digest = MessageDigest.getInstance("SHA-256")
    HexFormat.of().formatHex(digest.digest(rawToken.getBytes(StandardCharsets.UTF_8)))
