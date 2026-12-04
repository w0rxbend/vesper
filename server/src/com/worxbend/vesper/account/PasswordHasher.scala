package com.worxbend.vesper.account

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Arrays
import java.util.Base64
import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters

object PasswordHasher:
  val MemoryKiB: Int = 19456
  val Iterations: Int = 2
  val Parallelism: Int = 1
  val HashByteCount: Int = 32
  val SaltByteCount: Int = 16

  def phc(password: String, salt: Array[Byte]): String =
    val hash = derive(password, salt, standardCost, HashByteCount)
    val encoded = prefix + encode(salt) + "$" + encode(hash)
    Arrays.fill(hash, 0.toByte)
    encoded

  def matches(password: String, stored: String): Boolean =
    parsed(stored) match
      case Some(phc) if sameCost(phc) => hashesEqual(password, phc)
      case _ => false

  def matchesUnknown(password: String): Boolean =
    matches(password, unknownPhc)

  private lazy val unknownPhc: String =
    val salt = new Array[Byte](SaltByteCount)
    new SecureRandom().nextBytes(salt)
    phc("vesper-unknown-email", salt)

  private def prefix: String =
    "$argon2id$v=19$m=" + MemoryKiB + ",t=" + Iterations + ",p=" + Parallelism + "$"

  private def standardCost: Cost =
    new Cost(MemoryKiB, Iterations, Parallelism)

  private def parsed(stored: String): Option[ParsedPhc] =
    val parts = stored.split("\\$", -1)
    if parts.length != 6 || parts(0).nonEmpty || parts(1) != "argon2id" || parts(2) != "v=19" then None
    else
      cost(parts(3)).flatMap { parsedCost =>
        decode(parts(4)).flatMap { salt =>
          decode(parts(5)).map { hash =>
            new ParsedPhc(salt, hash, parsedCost)
          }
        }
      }

  private def cost(text: String): Option[Cost] =
    val parts = text.split(",")
    if parts.length != 3 then None
    else
      for
        memoryKiB <- number(parts(0), "m=")
        iterations <- number(parts(1), "t=")
        parallelism <- number(parts(2), "p=")
      yield new Cost(memoryKiB, iterations, parallelism)

  private def number(text: String, prefix: String): Option[Int] =
    if text.startsWith(prefix) then text.drop(prefix.length).toIntOption else None

  private def sameCost(phc: ParsedPhc): Boolean =
    phc.cost.memoryKiB == MemoryKiB &&
      phc.cost.iterations == Iterations &&
      phc.cost.parallelism == Parallelism &&
      phc.salt.length == SaltByteCount &&
      phc.hash.length == HashByteCount

  private def hashesEqual(password: String, phc: ParsedPhc): Boolean =
    val actual = derive(password, phc.salt, standardCost, phc.hash.length)
    try MessageDigest.isEqual(actual, phc.hash)
    finally Arrays.fill(actual, 0.toByte)

  private def derive(password: String, salt: Array[Byte], cost: Cost, hashByteCount: Int): Array[Byte] =
    val parameters = new Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
      .withVersion(Argon2Parameters.ARGON2_VERSION_13)
      .withMemoryAsKB(cost.memoryKiB)
      .withIterations(cost.iterations)
      .withParallelism(cost.parallelism)
      .withSalt(salt)
      .build()
    val generator = new Argon2BytesGenerator()
    generator.init(parameters)
    val hash = new Array[Byte](hashByteCount)
    val chars = password.toCharArray
    try
      val written = generator.generateBytes(chars, hash)
      if written != hashByteCount then failHash(written)
      hash
    finally Arrays.fill(chars, '\u0000')

  private def encode(bytes: Array[Byte]): String =
    Base64.getEncoder.encodeToString(bytes).filterNot(_ == '=')

  private def decode(text: String): Option[Array[Byte]] =
    if text.isEmpty || !text.forall(isBase64) then None
    else
      val padding = "=" * ((4 - text.length % 4) % 4)
      try Some(Base64.getDecoder.decode(text + padding))
      catch case _: IllegalArgumentException => None

  private def isBase64(char: Char): Boolean =
    char.isLetterOrDigit || char == '+' || char == '/'

  private def failHash(written: Int): Nothing =
    throw IllegalStateException("Argon2 wrote " + written + " bytes")

  private final class Cost(val memoryKiB: Int, val iterations: Int, val parallelism: Int)

  private final class ParsedPhc(val salt: Array[Byte], val hash: Array[Byte], val cost: Cost)
