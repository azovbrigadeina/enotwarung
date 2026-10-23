// src/domain/auth/auth-service.ts
import crypto from 'crypto';
import {
  hashPassword,
  hashPin,
  SessionPayload,
  signSessionToken,
  verifyPassword,
  verifyPin,
} from './crypto';
import { PinRateLimiter } from './rate-limit';
import { WarungRepository } from '@/server/repository-types';

export interface AuthUserRecord {
  id: string;
  name: string;
  role: 'owner' | 'cashier';
  email: string | null;
  passwordHash: string | null;
  pinHash: string | null;
  isActive: boolean;
}

export interface PublicUserSummary {
  id: string;
  name: string;
  role: 'owner' | 'cashier';
  email: string | null;
  hasPin: boolean;
  isActive: boolean;
}

export class AuthService {
  constructor(
    private readonly repo: WarungRepository,
    private readonly rateLimiter: PinRateLimiter,
    private readonly jwtSecret: string
  ) {}

  private assertOwner(actor: SessionPayload): void {
    if (actor.role !== 'owner') {
      throw new Error('Hanya Owner yang dapat mengelola pengguna.');
    }
  }

  private toPublic(u: AuthUserRecord): PublicUserSummary {
    return {
      id: u.id,
      name: u.name,
      role: u.role,
      email: u.email,
      hasPin: Boolean(u.pinHash),
      isActive: u.isActive,
    };
  }

  async listUsers(actor: SessionPayload): Promise<PublicUserSummary[]> {
    this.assertOwner(actor);
    const users = await this.repo.listUsers();
    return users.map((u) => this.toPublic(u));
  }

  async createUser(
    actor: SessionPayload,
    input: {
      name: string;
      role: 'owner' | 'cashier';
      pin?: string;
      email?: string | null;
      password?: string | null;
    }
  ): Promise<PublicUserSummary> {
    this.assertOwner(actor);
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error('Nama pengguna wajib diisi.');
    }

    const existingUsers = await this.repo.listUsers();

    let pinHash: string | null = null;
    if (input.pin && input.pin.trim() !== '') {
      const cleanPin = input.pin.trim();
      for (const existing of existingUsers) {
        if (existing.pinHash && (await verifyPin(cleanPin, existing.pinHash))) {
          throw new Error('PIN tersebut sudah digunakan oleh pengguna lain.');
        }
      }
      pinHash = await hashPin(cleanPin);
    } else if (input.role === 'cashier') {
      throw new Error('Kasir wajib memiliki PIN 4 sampai 6 angka.');
    }

    let email: string | null = null;
    let passwordHash: string | null = null;
    if (input.email && input.email.trim() !== '') {
      email = input.email.trim().toLowerCase();
      if (existingUsers.some((u) => u.email?.toLowerCase() === email)) {
        throw new Error('Email sudah digunakan oleh pengguna lain.');
      }
    } else if (input.role === 'owner' && !pinHash) {
      throw new Error('Owner wajib memiliki Email atau PIN.');
    }

    if (input.password && input.password.trim() !== '') {
      passwordHash = await hashPassword(input.password.trim());
    }

    const created: AuthUserRecord = {
      id: crypto.randomUUID(),
      name: trimmedName,
      role: input.role,
      email,
      passwordHash,
      pinHash,
      isActive: true,
    };
    await this.repo.saveUser(created);

    return this.toPublic(created);
  }

  async updateUser(
    actor: SessionPayload,
    userId: string,
    patch: {
      name?: string;
      role?: 'owner' | 'cashier';
      pin?: string;
      email?: string | null;
      password?: string;
      isActive?: boolean;
    }
  ): Promise<PublicUserSummary> {
    this.assertOwner(actor);
    const target = await this.repo.findUserById(userId);
    if (!target) {
      throw new Error('Pengguna tidak ditemukan.');
    }
    const existingUsers = await this.repo.listUsers();

    if (patch.isActive === false && target.id === actor.userId) {
      throw new Error('Owner tidak dapat menonaktifkan akunnya sendiri yang sedang aktif.');
    }

    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error('Nama pengguna wajib diisi.');
      target.name = trimmed;
    }

    if (patch.role !== undefined) {
      if (target.id === actor.userId && patch.role !== 'owner') {
        throw new Error('Tidak dapat mengubah role akun Owner sendiri menjadi Kasir.');
      }
      target.role = patch.role;
    }

    if (patch.pin !== undefined && patch.pin.trim() !== '') {
      const cleanPin = patch.pin.trim();
      for (const existing of existingUsers) {
        if (
          existing.id !== target.id &&
          existing.pinHash &&
          (await verifyPin(cleanPin, existing.pinHash))
        ) {
          throw new Error('PIN tersebut sudah digunakan oleh pengguna lain.');
        }
      }
      target.pinHash = await hashPin(cleanPin);
    }

    if (patch.email !== undefined) {
      const cleanEmail = patch.email ? patch.email.trim().toLowerCase() : null;
      if (
        cleanEmail &&
        existingUsers.some((u) => u.id !== target.id && u.email?.toLowerCase() === cleanEmail)
      ) {
        throw new Error('Email sudah digunakan oleh pengguna lain.');
      }
      target.email = cleanEmail;
    }

    if (patch.password !== undefined && patch.password.trim() !== '') {
      target.passwordHash = await hashPassword(patch.password.trim());
    }

    if (patch.isActive !== undefined) {
      target.isActive = patch.isActive;
    }

    await this.repo.saveUser(target);
    return this.toPublic(target);
  }

  async loginWithPin(
    pin: string,
    clientKey: string
  ): Promise<{ user: SessionPayload; token: string }> {
    this.rateLimiter.checkAllowed(clientKey);

    const users = await this.repo.listUsers();
    const activePinUsers = users.filter((u) => u.isActive && u.pinHash);
    for (const candidate of activePinUsers) {
      const matched = await verifyPin(pin, candidate.pinHash!);
      if (matched) {
        this.rateLimiter.reset(clientKey);
        const sessionUser: SessionPayload = {
          userId: candidate.id,
          name: candidate.name,
          role: candidate.role,
        };
        const token = await signSessionToken(sessionUser, this.jwtSecret);
        return { user: sessionUser, token };
      }
    }

    this.rateLimiter.recordFailure(clientKey);
    throw new Error('PIN tidak dikenali. Silakan coba lagi.');
  }

  async loginWithEmail(
    email: string,
    password: string
  ): Promise<{ user: SessionPayload; token: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const candidate = await this.repo.findUserByEmail(normalizedEmail);

    if (!candidate || !candidate.isActive || !candidate.passwordHash) {
      throw new Error('Email atau password tidak sesuai.');
    }

    const valid = await verifyPassword(password, candidate.passwordHash);
    if (!valid) {
      throw new Error('Email atau password tidak sesuai.');
    }

    const sessionUser: SessionPayload = {
      userId: candidate.id,
      name: candidate.name,
      role: candidate.role,
    };
    const token = await signSessionToken(sessionUser, this.jwtSecret);
    return { user: sessionUser, token };
  }
}
