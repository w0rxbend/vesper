package com.worxbend.vesper.file

/** Part boundaries stay inside S3's 10,000 part cap and its 5 MiB minimum. */
class PartPlanTests extends munit.FunSuite:
  private val Mebibyte: Long = 1024L * 1024L
  private val TenGibibytes: Long = 10L * 1024L * Mebibyte

  test("10 GiB splits into 1280 parts of 8 MiB"):
    assertEquals(PartPlan.partSizeBytes(TenGibibytes), 8L * Mebibyte)
    assertEquals(PartPlan.partCount(TenGibibytes), 1280)

  test("one byte is a single short part on an 8 MiB boundary"):
    assertEquals(PartPlan.partSizeBytes(1L), 8L * Mebibyte)
    assertEquals(PartPlan.partCount(1L), 1)
    assertEquals(PartPlan.partBytes(1L, 1), 1L)

  test("one byte past 8 MiB is a full part plus a one-byte tail"):
    val size = 8L * Mebibyte + 1L
    assertEquals(PartPlan.partCount(size), 2)
    assertEquals(PartPlan.partBytes(size, 1), 8L * Mebibyte)
    assertEquals(PartPlan.partBytes(size, 2), 1L)

  test("an empty object is one empty part"):
    assertEquals(PartPlan.partCount(0L), 1)
    assertEquals(PartPlan.partBytes(0L, 1), 0L)

  test("a proxy part grows past 64 MiB only above the slot budget"):
    val over = PartPlan.ProxyPartMaxBytes * PartPlan.PartSlots + 1L
    assert(PartPlan.partSizeBytes(over) > PartPlan.ProxyPartMaxBytes)
    assert(PartPlan.partSizeBytes(PartPlan.ProxyPartMaxBytes * PartPlan.PartSlots) <= PartPlan.ProxyPartMaxBytes)
