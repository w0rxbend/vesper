package com.worxbend.vesper.account

/** The profile fields an account edits about itself, next to its display name. */
final case class Profile(status: AccountStatus, statusText: String, accent: String, avatarFileId: Option[String])

/** An account with its profile, as GET and PATCH /api/account show it to the owner. */
final case class AccountView(account: Account, profile: Profile)

/** A PATCH /api/account request: each field is None when the request leaves it unchanged. */
final case class ProfileEdit(
  displayName: Option[String],
  statusText: Option[String],
  status: Option[AccountStatus],
  accent: Option[String],
)

/** What decides whether others see an account as online: its status and its `privacy.showStatus` setting. */
final case class PresenceSetting(status: AccountStatus, showStatus: Boolean)
