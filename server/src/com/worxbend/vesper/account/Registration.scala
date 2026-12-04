package com.worxbend.vesper.account

final class Registration private[account] (
  val email: String,
  val password: String,
  val handle: String,
  val displayName: String,
)
