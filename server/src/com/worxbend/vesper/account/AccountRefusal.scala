package com.worxbend.vesper.account

enum AccountRefusal:
  case Invalid(message: String)
  case Conflict(message: String)
  case Denied
  case Unauthenticated
  case Limited

object AccountRefusal:
  val InvalidRequest: String = "Request is invalid."
  val DeniedMessage: String = "Email or password is wrong."
  val UnauthenticatedMessage: String = "Sign in required."
  val LimitedMessage: String = "Too many registration attempts."
  val SignInLimitedMessage: String = "Too many sign-in attempts. Try again later."
