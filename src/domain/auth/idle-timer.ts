// src/domain/auth/idle-timer.ts
export class IdleSessionGuard {
  private lastActivityAt: number;

  constructor(
    private readonly timeoutMs: number = 3 * 60 * 1000,
    initialTimestamp: number = Date.now()
  ) {
    this.lastActivityAt = initialTimestamp;
  }

  recordActivity(now: number = Date.now()): void {
    this.lastActivityAt = now;
  }

  checkExpired(now: number = Date.now()): boolean {
    return now - this.lastActivityAt > this.timeoutMs;
  }

  getRemainingMs(now: number = Date.now()): number {
    return Math.max(0, this.timeoutMs - (now - this.lastActivityAt));
  }
}
