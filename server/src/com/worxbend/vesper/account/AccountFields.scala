package com.worxbend.vesper.account

import java.util.Locale

object AccountFields:
  private val EmailMax: Int = 254
  private val PasswordMin: Int = 10
  private val PasswordMax: Int = 200
  private val DisplayNameMin: Int = 1
  private val DisplayNameMax: Int = 40
  private val StatusTextMax: Int = 80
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

  /** 0 to 80 characters, no line breaks or other control characters. */
  def statusText(raw: String): Either[AccountRefusal, String] =
    if raw.length <= StatusTextMax && !raw.exists(Character.isISOControl) then Right(raw)
    else Left(AccountRefusal.Invalid("Status text is invalid."))

  def status(raw: String): Either[AccountRefusal, AccountStatus] =
    AccountStatus.parse(raw).toRight(AccountRefusal.Invalid("Status is invalid."))

  /** One of `AccentPalette`, compared without case and stored lowercase. */
  def accent(raw: String): Either[AccountRefusal, String] =
    val lowered = raw.toLowerCase(Locale.ROOT)
    if AccentPalette.contains(lowered) then Right(lowered)
    else Left(AccountRefusal.Invalid("Accent is invalid."))

  /** The fixed accent colors an account may pick. The first is the default. */
  val AccentPalette: Vector[String] =
    Vector("#7c5cff", "#5b8cff", "#22b8cf", "#34d399", "#f5b83d", "#ff8a4c", "#ff4d6d", "#e879f9")

  val DefaultAccent: String = AccentPalette.head
