// tests/domain/idle-timer.test.ts
import { describe, expect, it } from 'vitest';
import { IdleSessionGuard } from '@/domain/idle-timer';

describe('idle-timer', () => {
  it('expires after timeout and reports remaining time', () => {
    const guard = new IdleSessionGuard(3000, 0);
    expect(guard.checkExpired(2999)).toBe(false);
    expect(guard.checkExpired(3001)).toBe(true);
    expect(guard.getRemainingMs(1000)).toBe(2000);
    guard.recordActivity(2500);
    expect(guard.checkExpired(4000)).toBe(false);
    expect(guard.checkExpired(5501)).toBe(true);
  });
});
