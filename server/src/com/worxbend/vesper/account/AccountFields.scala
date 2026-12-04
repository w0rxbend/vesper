package com.worxbend.vesper.account

import java.util.Locale

object AccountFields:
  private val EmailMax: Int = 254
  private val PasswordMin: Int = 10
  private val PasswordMax: Int = 200
  private val DisplayNameMin: Int = 1
  private val DisplayNameMax: Int = 40
  private val HandlePattern = "^[a-z0-9_]{3,20}$".r
  private val EmailPattern = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$".r

  def email(raw: String): Either[AccountRefusal, String] =
    val lowered = raw.toLowerCase(Locale.ROOT)
    if lowered.length <= EmailMax && EmailPattern.matches(lowered) then Right(lowered)
    else Left(AccountRefusal.Invalid("Email is invalid."))

  def password(raw: String): Either[AccountRefusal, String] =
    if raw.length >= PasswordMin && raw.length <= PasswordMax then Right(raw)
    else Left(AccountRefusal.Invalid("Password is invalid."))

  def handle(raw: String): Either[AccountRefusal, String] =
    if HandlePattern.matches(raw) then Right(raw)
    else Left(AccountRefusal.Invalid("Handle is invalid."))

  def displayName(raw: String): Either[AccountRefusal, String] =
    if raw.length >= DisplayNameMin && raw.length <= DisplayNameMax then Right(raw)
    else Left(AccountRefusal.Invalid("Display name is invalid."))
