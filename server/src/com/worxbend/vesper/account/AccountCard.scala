package com.worxbend.vesper.account

/**
 * The public face of an account as other accounts see it. `avatarFileId` is None
 * when the account has no avatar or when the viewer may not see it.
 */
final case class AccountCard(id: AccountId, handle: String, displayName: String, avatarFileId: Option[String])

object AccountCard:
  /** The versioned avatar address; the file id changes with every upload, so caches never serve a stale image. */
  def avatarUrl(accountId: AccountId, avatarFileId: Option[String]): Option[String] =
    avatarFileId.map(fileId => s"/api/avatars/${accountId.text}?v=$fileId")

  /** The `avatarUrl` JSON value: the address, or null. */
  def avatarJson(card: AccountCard): ujson.Value =
    avatarUrl(card.id, card.avatarFileId).fold[ujson.Value](ujson.Null)(ujson.Str(_))
