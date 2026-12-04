package com.worxbend.vesper.account

opaque type AccountId = String

object AccountId:
  def apply(raw: String): AccountId = raw

  extension (id: AccountId)
    def text: String = id
