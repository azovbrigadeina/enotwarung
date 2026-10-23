// src/domain/auth/crypto.ts
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';

export interface SessionPayload {
  userId: string;
  name: string;
  role: 'owner' | 'cashier';
}

const PIN_REGEX = /^\d{4,6}$/;

export async function hashPin(pin: string): Promise<string> {
  if (!PIN_REGEX.test(pin)) {
    throw new Error('PIN harus berupa 4 sampai 6 angka.');
  }
  return bcrypt.hash(pin, 10);
}

export async function verifyPin(pin: string, hash: string): Promise<boolean> {
  if (!PIN_REGEX.test(pin)) {
    return false;
  }
  return bcrypt.compare(pin, hash);
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 6) {
    throw new Error('Password minimal 6 karakter.');
  }
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function signSessionToken(
  payload: SessionPayload,
  secret: string,
  expiresIn: string = '12h'
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

export async function verifySessionToken(
  token: string,
  secret: string
): Promise<SessionPayload> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);
  return {
    userId: String(payload.userId),
    name: String(payload.name),
    role: payload.role === 'owner' ? 'owner' : 'cashier',
  };
}
