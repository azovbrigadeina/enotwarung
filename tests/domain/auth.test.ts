// tests/domain/auth.test.ts
import { describe, expect, it } from 'vitest';
import { hashPin, hashPassword, signSessionToken, verifySessionToken } from '@/domain/auth/crypto';
import { PinRateLimiter } from '@/domain/auth/rate-limit';
import { AuthService, AuthUserRecord } from '@/domain/auth/auth-service';
import { InMemoryRepository } from '../helpers/in-memory-repo';

async function makeService(users: AuthUserRecord[]) {
  const repo = new InMemoryRepository();
  for (const u of users) await repo.saveUser(u);
  const limiter = new PinRateLimiter(5, 60_000);
  const service = new AuthService(repo, limiter, 'test-secret-key-minimum-32-chars!!');
  return { repo, service };
}

describe('auth module', () => {
  it('validates 4-6 digit numeric format before hashing PIN', async () => {
    await expect(hashPin('12a4')).rejects.toThrow('PIN harus berupa 4 sampai 6 angka.');
    await expect(hashPin('123')).rejects.toThrow('PIN harus berupa 4 sampai 6 angka.');
    const hashed = await hashPin('123456');
    expect(hashed).toBeTruthy();
  });

  it('allows cashier login by 4-6 digit PIN and rejects wrong PIN', async () => {
    const pinHash = await hashPin('2468');
    const { service } = await makeService([
      {
        id: 'u-cashier-1',
        name: 'Mbak Siti',
        role: 'cashier',
        email: null,
        passwordHash: null,
        pinHash,
        isActive: true,
      },
    ]);

    const res = await service.loginWithPin('2468', 'tablet-1');
    expect(res.user.name).toBe('Mbak Siti');
    expect(res.user.role).toBe('cashier');

    const verified = await verifySessionToken(res.token, 'test-secret-key-minimum-32-chars!!');
    expect(verified.userId).toBe('u-cashier-1');

    await expect(service.loginWithPin('9999', 'tablet-1')).rejects.toThrow(
      'PIN tidak dikenali. Silakan coba lagi.'
    );
  });

  it('locks PIN login after 5 consecutive failed attempts within 60 seconds', async () => {
    const pinHash = await hashPin('2468');
    const { service } = await makeService([
      {
        id: 'u-cashier-1',
        name: 'Mbak Siti',
        role: 'cashier',
        email: null,
        passwordHash: null,
        pinHash,
        isActive: true,
      },
    ]);

    for (let i = 0; i < 5; i++) {
      await expect(service.loginWithPin('0000', 'tablet-1')).rejects.toThrow(
        'PIN tidak dikenali. Silakan coba lagi.'
      );
    }

    await expect(service.loginWithPin('2468', 'tablet-1')).rejects.toThrow(
      'Terlalu banyak percobaan PIN gagal. Tunggu 1 menit.'
    );
  });

  it('allows owner login via email and password', async () => {
    const passwordHash = await hashPassword('RahasiaOwner123');
    const { service } = await makeService([
      {
        id: 'u-owner-1',
        name: 'Pak Budi (Owner)',
        role: 'owner',
        email: 'owner@warung.id',
        passwordHash,
        pinHash: null,
        isActive: true,
      },
    ]);

    const res = await service.loginWithEmail('owner@warung.id', 'RahasiaOwner123');
    expect(res.user.role).toBe('owner');
  });
});
