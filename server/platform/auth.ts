import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { promisify } from 'util';
import { getConfig, setConfig } from '../db/db.js';
import { verifySession } from './sessions.js';

/**
 * Single-user auth.
 *
 * On first run the user sets a password via POST /api/auth/setup. Logging
 * in mints a session token (see services/sessions.ts) which is what the
 * `token` cookie — or an `Authorization: Bearer` header — carries from
 * then on. The password itself is never used as a credential after login.
 *
 * Passwords are hashed with scrypt and a per-password salt. The previous
 * unsalted single-round SHA-256 hashes are still accepted once and
 * transparently re-hashed on the next successful login, so upgrading the
 * app doesn't lock anyone out.
 */

const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;
const SCRYPT_PREFIX = 'scrypt';

// Node's defaults (N=16384, r=8, p=1) — recorded explicitly because they
// are baked into every stored hash and must not drift.
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

/**
 * Async by design. scrypt is deliberately expensive — roughly 100ms of
 * solid CPU — and the synchronous variant would block the event loop for
 * that long on every login, stalling every other in-flight request.
 */
const scryptAsync = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

function scryptHash(password: string, salt: Buffer): Promise<Buffer> {
  return scryptAsync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
}

/** Formats as `scrypt:<saltB64>:<hashB64>`. */
async function formatHash(password: string, salt: Buffer): Promise<string> {
  const hash = await scryptHash(password, salt);
  return [SCRYPT_PREFIX, salt.toString('base64'), hash.toString('base64')].join(':');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // timingSafeEqual throws on length mismatch, which would itself leak
  // length — compare lengths separately and always run the comparison.
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyScrypt(password: string, stored: string): Promise<boolean> {
  const [, saltB64, hashB64] = stored.split(':');
  if (!saltB64 || !hashB64) return false;

  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptHash(password, Buffer.from(saltB64, 'base64'));
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function verifyLegacySha256(password: string, stored: string): boolean {
  const digest = crypto.createHash('sha256').update(password).digest('hex');
  return safeEqual(digest, stored);
}

// ── Password-free mode ──

/**
 * Password-free mode: the app trusts every request and never asks for a
 * password.
 *
 * Only safe because the server then listens on 127.0.0.1 alone (see
 * `listenHost()`), so the only ways in are a browser on the Mac itself and
 * Tailscale Serve, which proxies to 127.0.0.1 and only admits devices on
 * the owner's tailnet. The plain-HTTP LAN address (http://<mac-ip>:3000)
 * stops answering — nobody on the shop Wi-Fi can reach the data.
 *
 * On by default for the macOS installer path: `run-server.sh` (what the
 * LaunchAgent runs) exports VIEWPOINT_NATIVE_MAC=1. `PASSWORD_FREE=0` in
 * .env turns it back off; `PASSWORD_FREE=1` turns it on anywhere else.
 * Never enable it behind a public reverse proxy (Caddy/nginx) — those also
 * connect from 127.0.0.1, so the whole internet would be let in.
 */
export function isPasswordFree(): boolean {
  const flag = process.env.PASSWORD_FREE;
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  return process.env.VIEWPOINT_NATIVE_MAC === '1';
}

/** Interface the server binds to — loopback only in password-free mode. */
export function listenHost(): string {
  return isPasswordFree() ? '127.0.0.1' : '0.0.0.0';
}

/**
 * Host names a password-free server answers to: this Mac, the tailnet
 * (Tailscale Serve keeps the browser's `<mac>.<tailnet>.ts.net` Host), and
 * APP_PUBLIC_URL's host if set.
 */
function isAllowedPasswordFreeHost(hostHeader: string | undefined): boolean {
  const host = (hostHeader ?? '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (name === 'localhost' || name === '127.0.0.1' || name === '[::1]') return true;
  if (name.endsWith('.ts.net')) return true;
  try {
    const publicUrl = process.env.APP_PUBLIC_URL;
    if (publicUrl && new URL(publicUrl).hostname.toLowerCase() === name) return true;
  } catch {
    // A malformed APP_PUBLIC_URL just doesn't add a host.
  }
  return false;
}

/**
 * Guard that only matters in password-free mode, where binding to
 * loopback is the whole access control. Two ways around that bind:
 *
 *  - DNS rebinding: a web page opened on this Mac points its own domain
 *    at 127.0.0.1 and reads the API as "same origin". Its requests still
 *    carry its own Host, so an allow-list of host names stops it.
 *  - Tailscale Funnel: if someone turns it on, the internet reaches the
 *    app through Tailscale's proxy. Funnel marks those requests with
 *    `Tailscale-Funnel-Request`.
 *
 * Mounted first in createApp(), so it covers the SPA, /api and /images.
 */
export function passwordFreeHostGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isPasswordFree()) {
    next();
    return;
  }
  if (req.headers['tailscale-funnel-request'] !== undefined || !isAllowedPasswordFreeHost(req.headers.host)) {
    res.status(403).type('text/plain').send('Forbidden');
    return;
  }
  next();
}

export function isPasswordSet(): boolean {
  return !!(process.env.APP_PASSWORD || getConfig('password_hash'));
}

/**
 * Checks a password at login time.
 *
 * Not used for per-request auth any more — scrypt is intentionally slow,
 * so running it on every request would be both a latency and a DoS
 * problem. Sessions cover that path instead.
 */
export async function verifyPassword(password: string): Promise<boolean> {
  if (!password) return false;

  // .env override takes precedence, as before.
  if (process.env.APP_PASSWORD) {
    return safeEqual(password, process.env.APP_PASSWORD);
  }

  const stored = getConfig('password_hash');
  if (!stored) return false;

  if (stored.startsWith(`${SCRYPT_PREFIX}:`)) {
    return verifyScrypt(password, stored);
  }

  // Legacy unsalted SHA-256 from before this change. Accept once, then
  // immediately upgrade the stored hash so it never matches this branch
  // again.
  if (verifyLegacySha256(password, stored)) {
    await setPassword(password);
    return true;
  }

  return false;
}

export async function setPassword(password: string): Promise<void> {
  setConfig('password_hash', await formatHash(password, crypto.randomBytes(SALT_BYTES)));
}

// ── Login rate limiting ──

/**
 * In-memory failed-login throttle. Single-process and reset on restart,
 * which is adequate here — it exists to make online password guessing
 * impractical, not to survive a reboot.
 */
const MAX_ATTEMPTS = 10;
const LOCKOUT_MS = 15 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

const attempts = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

export function isRateLimited(key: string): { limited: boolean; retryAfterSec: number } {
  const record = attempts.get(key);
  if (!record) return { limited: false, retryAfterSec: 0 };

  const now = Date.now();
  if (record.lockedUntil > now) {
    return { limited: true, retryAfterSec: Math.ceil((record.lockedUntil - now) / 1000) };
  }

  // Lockout served, or the window lapsed without hitting the limit.
  if (record.lockedUntil !== 0 || now - record.firstAt > ATTEMPT_WINDOW_MS) {
    attempts.delete(key);
  }

  return { limited: false, retryAfterSec: 0 };
}

export function recordFailedLogin(key: string): void {
  const now = Date.now();
  const record = attempts.get(key);

  if (!record || now - record.firstAt > ATTEMPT_WINDOW_MS) {
    attempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }

  record.count += 1;
  if (record.count >= MAX_ATTEMPTS) {
    record.lockedUntil = now + LOCKOUT_MS;
  }
}

export function clearLoginAttempts(key: string): void {
  attempts.delete(key);
}

/** Test seam — the throttle is module-level state that outlives an app. */
export function resetLoginAttempts(): void {
  attempts.clear();
}

// ── Middleware ──

/** Pulls a session token from the Authorization header or the cookie. */
export function extractToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }
  return req.cookies?.token;
}

export function isAuthenticated(req: Request): boolean {
  const token = extractToken(req);
  return !!token && verifySession(token);
}

/**
 * Auth gate. Skips:
 *  - POST /api/auth/setup (first-run password creation)
 *  - POST /api/auth/login
 *  - GET /api/auth/status
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const publicPaths = ['/api/auth/setup', '/api/auth/login', '/api/auth/status'];
  if (publicPaths.includes(req.path)) {
    next();
    return;
  }

  // Password-free mode, or no password set yet (first-run state):
  // everything is open.
  if (isPasswordFree() || !isPasswordSet()) {
    next();
    return;
  }

  if (isAuthenticated(req)) {
    next();
    return;
  }

  res.status(401).json({ error: 'Unauthorized. Please log in.' });
}

/**
 * Bare auth gate with no public-path exemptions, for non-API mounts.
 *
 * Used for /images, which serves receipt photographs and was previously
 * mounted ahead of authMiddleware — i.e. readable by anyone who could
 * reach the port.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (isPasswordFree() || !isPasswordSet() || isAuthenticated(req)) {
    next();
    return;
  }
  res.status(401).json({ error: 'Unauthorized. Please log in.' });
}
