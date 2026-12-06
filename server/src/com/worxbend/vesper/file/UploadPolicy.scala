package com.worxbend.vesper.file

import com.worxbend.vesper.http.UploadBudget

/** The quotas a new upload session is checked against. */
final class UploadPolicy(budget: UploadBudget, val caps: UploadCaps):
  def take(accountId: String, byteCount: Long, nowMillis: Long): Boolean =
    budget.take(accountId, byteCount, nowMillis)

  def overFile(byteSize: Long): Boolean =
    byteSize > PartPlan.MaxObjectBytes || capped(byteSize, caps.maxFileBytes)

  def overPart(byteSize: Long): Boolean =
    PartPlan.partSizeBytes(byteSize) > caps.maxPartBytes

  def overQuota(usedBytes: Long, byteSize: Long): Boolean =
    capped(byteSize, caps.accountQuotaBytes) ||
      (caps.accountQuotaBytes > 0L && usedBytes > caps.accountQuotaBytes - byteSize)

  private def capped(byteSize: Long, cap: Long): Boolean =
    cap > 0L && byteSize > cap
