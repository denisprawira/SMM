/**
 * Progress write throttle (DESIGN §7.5 step 4): a write happens when ≥ 1 s passed or the percentage moved ≥ 5 points,
 * and always when the upload first reaches 100 % (so `bytesTransferred` ends at the file size).
 * Pure, so the rule is unit-tested; `PublishRunner` does the DB write, the cancel check and the lease renewal.
 */
export class ProgressThrottle {
  private lastAt: number
  private lastPct: number

  constructor(
    startedAt: number,
    private readonly minIntervalMs = 1000,
    private readonly minStepPct = 5,
  ) {
    this.lastAt = startedAt
    this.lastPct = 0
  }

  static percent(sent: number, total: number) {
    if (!(total > 0)) return 0
    return Math.max(0, Math.min(100, Math.floor((sent * 100) / total)))
  }

  /** Returns the percentage to write now, or null to skip this update. */
  next(sent: number, total: number, nowMs: number): number | null {
    const pct = ProgressThrottle.percent(sent, total)
    const finished = pct === 100 && this.lastPct < 100
    if (!finished && nowMs - this.lastAt < this.minIntervalMs && pct - this.lastPct < this.minStepPct) return null
    this.lastAt = nowMs
    this.lastPct = pct
    return pct
  }
}
