package com.worxbend.vesper.account

object JsonBody:
  def fields(raw: String): Either[AccountRefusal, ujson.Obj] =
    try
      ujson.read(raw) match
        case obj: ujson.Obj => Right(obj)
        case _ => Left(invalidRequest)
    catch
      case _: ujson.ParseException => Left(invalidRequest)
      case _: ujson.IncompleteParseException => Left(invalidRequest)

  def text(obj: ujson.Obj, name: String): Either[AccountRefusal, String] =
    obj.value.get(name) match
      case Some(field: ujson.Str) => Right(field.str)
      case _ => Left(invalidRequest)

  private val invalidRequest: AccountRefusal =
    AccountRefusal.Invalid(AccountRefusal.InvalidRequest)
