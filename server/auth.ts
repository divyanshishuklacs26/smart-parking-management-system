import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { isSupabaseConfigured } from './supabase.ts';
import { sbVerifyBearerToken } from './supabase-backend.ts';
import type { UserProfile, UserRole } from '../src/types/parking.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningKey(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export interface TokenPayload {
  sub: string;
  role: UserRole;
  name: string;
  email: string;
  exp: number;
}

export function signSessionToken(user: UserProfile): string {
  const payload: TokenPayload = {
    sub: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    exp: Date.now() + 1000 * 60 * 60 * 12,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.sub || !parsed.role || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  authUser?: TokenPayload;
  authProfile?: UserProfile;
  accessToken?: string;
  isSupabaseJwt?: boolean;
}

async function resolveBearerAuth(req: AuthenticatedRequest, token: string): Promise<boolean> {
  if (isSupabaseConfigured()) {
    const verified = await sbVerifyBearerToken(token);
    if (!verified) return false;
    req.authUser = {
      sub: verified.sub,
      role: verified.role,
      name: verified.name,
      email: verified.email,
      exp: Date.now() + 1000 * 60 * 60,
    };
    req.authProfile = verified.profile;
    req.accessToken = token;
    req.isSupabaseJwt = verified.isSupabaseJwt;
    return true;
  }

  const verified = verifySessionToken(token);
  if (!verified) return false;
  req.authUser = verified;
  req.accessToken = token;
  req.isSupabaseJwt = false;
  return true;
}

export async function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) {
        await resolveBearerAuth(req, token);
      }
    }
    next();
  } catch {
    next();
  }
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  try {
    const ok = await resolveBearerAuth(req, token);
    if (!ok) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: 'Session verification failed. Please sign in again.' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({
        error: `Access restricted to ${roles.join(' or ')} accounts.`,
      });
      return;
    }
    next();
  };
}
