// tests/domain/idle-timer.test.ts
import { describe, expect, it } from 'vitest';
import { IdleSessionGuard } from '@/domain/auth/idle-timer';

describe('IdleSessionGuard (Auto-Logout Kasir)', () => {
  it('expires after 3 minutes (180,000 ms) of inactivity and resets on activity', () => {
    const guard = new IdleSessionGuard(3 * 60 * 1000, 1_000_000);
    expect(guard.checkExpired(1_100_000)).toBe(false);
    expect(guard.checkExpired(1_180_001)).toBe(true);

    guard.recordActivity(1_150_000);
    expect(guard.checkExpired(1_300_000)).toBe(false);
    expect(guard.checkExpired(1_330_001)).toBe(true);
  });
});
