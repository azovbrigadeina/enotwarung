// src/domain/auth/rate-limit.ts
interface AttemptBucket {
  count: number;
  firstAttemptAt: number;
}

export class PinRateLimiter {
  private buckets = new Map<string, AttemptBucket>();

  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 60_000
  ) {}

  checkAllowed(key: string, now = Date.now()): void {
    const bucket = this.buckets.get(key);
    if (!bucket) return;

    if (now - bucket.firstAttemptAt > this.windowMs) {
      this.buckets.delete(key);
      return;
    }

    if (bucket.count >= this.maxAttempts) {
      throw new Error('Terlalu banyak percobaan PIN gagal. Tunggu 1 menit.');
    }
  }

  recordFailure(key: string, now = Date.now()): void {
    const bucket = this.buckets.get(key);
    if (!bucket || now - bucket.firstAttemptAt > this.windowMs) {
      this.buckets.set(key, { count: 1, firstAttemptAt: now });
      return;
    }
    bucket.count += 1;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
