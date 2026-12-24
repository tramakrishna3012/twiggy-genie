/**
 * Authentication, sessions and profiles (SYSTEM_DESIGN.md §3.6, DB_DESIGN.md TX1).
 *
 * - Passwords: scrypt (N=2^15, r=8, p=1), stored as `scrypt$N$r$p$salt$hash`.
 * - Tokens: `tg_` + 32 random bytes (base64url). Only sha256(token) is stored. TTL 7 days.
 * - The delivery address can be changed only through the profile endpoint (the UI settings),
 *   never through cart or order inputs.
 */
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import {
  CITY_CENTERS,
  EvalTokenSchema,
  LoginSchema,
  ProfileUpdateSchema,
  SignupSchema,
  allergenMask,
  newId,
  rupeesToPaise,
  type Allergen,
  type SessionClient,
  type UserProfile,
} from '@twiggy/shared';
import type { ServiceContext } from '../context.js';
import { one, run } from '../db/statements.js';
import type { UserRow } from '../db/types.js';
import { AppError, parseInput } from '../http/errors.js';

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

const SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const scryptOpts = (N: number, r: number, p: number): ScryptOptions => ({ N, r, p, maxmem: 128 * N * r * 2 });

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const encodeHash = (salt: Buffer, key: Buffer): string =>
  `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return encodeHash(salt, await scryptAsync(password, salt, KEY_LEN, scryptOpts(SCRYPT_N, SCRYPT_R, SCRYPT_P)));
}

/** Synchronous variant for the CLI seeder only (never on a request path). */
export function hashPasswordSync(password: string): string {
  const salt = randomBytes(16);
  return encodeHash(salt, scryptSync(password, salt, KEY_LEN, scryptOpts(SCRYPT_N, SCRYPT_R, SCRYPT_P)));
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 2 ** 20) return false;
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  if (expected.length === 0) return false;
  const actual = await scryptAsync(password, salt, expected.length, scryptOpts(N, r, p));
  return timingSafeEqual(actual, expected);
}

/** Used when the email is unknown, so response time does not reveal which emails exist. */
let dummyHash: string | undefined;
async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= await hashPassword('twiggy-timing-equaliser');
  await verifyPassword(password, dummyHash);
}

/** Sentinel for accounts that can authenticate only via issued tokens (eval users). */
export const NO_LOGIN_PASSWORD_HASH = '!no-login';

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface AuthContext {
  userId: string;
  sessionId: string;
}

export interface IssuedToken {
  token: string;
  expires_at: number;
  session_id: string;
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function issueSession(ctx: ServiceContext, userId: string, client: SessionClient): IssuedToken {
  const token = `tg_${randomBytes(32).toString('base64url')}`;
  const now = ctx.clock();
  const expiresAt = now + ctx.config.sessionTtlMs;
  const sessionId = newId('ses');
  ctx.db
    .transaction(() => {
      run(
        ctx.db,
        'INSERT INTO sessions (id, user_id, token_hash, client, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        sessionId,
        userId,
        hashToken(token),
        client,
        now,
        expiresAt,
      );
    })
    .immediate();
  return { token, expires_at: expiresAt, session_id: sessionId };
}

export function authenticateToken(ctx: ServiceContext, token: string): AuthContext | null {
  if (!token || token.length > 512) return null;
  const now = ctx.clock();
  const row = one<{ id: string; user_id: string; last_used_at: number | null }>(
    ctx.db,
    'SELECT id, user_id, last_used_at FROM sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?',
    hashToken(token),
    now,
  );
  if (!row) return null;
  if (row.last_used_at === null || now - row.last_used_at >= 60_000) {
    run(ctx.db, 'UPDATE sessions SET last_used_at = ? WHERE id = ?', now, row.id);
  }
  return { userId: row.user_id, sessionId: row.id };
}

export function revokeSession(ctx: ServiceContext, sessionId: string, userId: string): void {
  run(
    ctx.db,
    'UPDATE sessions SET revoked_at = MAX(?, created_at) WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
    ctx.clock(),
    sessionId,
    userId,
  );
}

/** Express middleware: `Authorization: Bearer <token>` → res.locals.auth. */
export function requireUser(ctx: ServiceContext): RequestHandler {
  return (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    const auth = match ? authenticateToken(ctx, match[1]!) : null;
    if (!auth) {
      next(new AppError('UNAUTHENTICATED'));
      return;
    }
    res.locals.auth = auth;
    next();
  };
}

export function authOf(res: Response): AuthContext {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth) throw new AppError('UNAUTHENTICATED');
  return auth;
}

// ---------------------------------------------------------------------------
// Users & profiles
// ---------------------------------------------------------------------------

export function getUserRow(ctx: ServiceContext, userId: string): UserRow {
  const row = one<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', userId);
  if (!row) throw new AppError('UNAUTHENTICATED', 'User no longer exists.');
  return row;
}

export function toProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    diet: row.diet,
    allergens: JSON.parse(row.allergens_json) as Allergen[],
    allergen_mask: row.allergen_mask,
    city: row.city,
    address: { line: row.address_line, lat: row.address_lat, lng: row.address_lng },
    budget_paise: row.budget_paise ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getProfile(ctx: ServiceContext, userId: string): UserProfile {
  return toProfile(getUserRow(ctx, userId));
}

interface NewUser {
  email: string;
  displayName: string;
  passwordHash: string;
  diet: UserRow['diet'];
  allergens: Allergen[];
  city: UserRow['city'];
  addressLine: string;
  lat: number;
  lng: number;
  budgetPaise: number | null;
}

function insertUser(ctx: ServiceContext, u: NewUser): string {
  const id = newId('usr');
  const now = ctx.clock();
  try {
    ctx.db
      .transaction(() => {
        run(
          ctx.db,
          `INSERT INTO users (id, email, display_name, password_hash, diet, allergens_json, allergen_mask, city,
                              address_line, address_lat, address_lng, budget_paise, created_at, updated_at)
           VALUES (@id, @email, @display_name, @password_hash, @diet, @allergens_json, @allergen_mask, @city,
                   @address_line, @address_lat, @address_lng, @budget_paise, @now, @now)`,
          {
            id,
            email: u.email,
            display_name: u.displayName,
            password_hash: u.passwordHash,
            diet: u.diet,
            allergens_json: JSON.stringify(u.allergens),
            allergen_mask: allergenMask(u.allergens),
            city: u.city,
            address_line: u.addressLine,
            address_lat: u.lat,
            address_lng: u.lng,
            budget_paise: u.budgetPaise,
            now,
          },
        );
      })
      .immediate();
  } catch (err) {
    if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new AppError('EMAIL_TAKEN');
    throw err;
  }
  return id;
}

export interface AuthResult {
  token: string;
  expires_at: number;
  user: UserProfile;
}

export async function signup(ctx: ServiceContext, body: unknown): Promise<AuthResult> {
  const input = parseInput(SignupSchema, body);
  if (one(ctx.db, 'SELECT 1 FROM users WHERE email = ?', input.email)) throw new AppError('EMAIL_TAKEN');
  const center = CITY_CENTERS[input.city];
  const passwordHash = await hashPassword(input.password); // outside any transaction
  const userId = insertUser(ctx, {
    email: input.email,
    displayName: input.display_name ?? input.email.split('@')[0]!.slice(0, 80),
    passwordHash,
    diet: input.diet,
    allergens: input.allergens,
    city: input.city,
    addressLine: input.address_line ?? `${input.city} (city centre)`,
    lat: input.address_lat ?? center.lat,
    lng: input.address_lng ?? center.lng,
    budgetPaise: input.budget_paise ?? null,
  });
  const issued = issueSession(ctx, userId, 'web');
  return { token: issued.token, expires_at: issued.expires_at, user: getProfile(ctx, userId) };
}

export async function login(ctx: ServiceContext, body: unknown): Promise<AuthResult> {
  const input = parseInput(LoginSchema, body);
  const row = one<UserRow>(ctx.db, 'SELECT * FROM users WHERE email = ?', input.email);
  if (!row) {
    await burnPasswordCheck(input.password);
    throw new AppError('INVALID_CREDENTIALS');
  }
  if (!(await verifyPassword(input.password, row.password_hash))) throw new AppError('INVALID_CREDENTIALS');
  const issued = issueSession(ctx, row.id, input.client);
  return { token: issued.token, expires_at: issued.expires_at, user: toProfile(row) };
}

export function updateProfile(ctx: ServiceContext, userId: string, body: unknown): UserProfile {
  const input = parseInput(ProfileUpdateSchema, body);
  const current = getUserRow(ctx, userId);
  const city = input.city ?? current.city;
  const cityChanged = city !== current.city;
  let lat = input.address_lat ?? current.address_lat;
  let lng = input.address_lng ?? current.address_lng;
  if (cityChanged && input.address_lat === undefined) {
    ({ lat, lng } = CITY_CENTERS[city]);
  }
  let budget = current.budget_paise ?? null;
  if (input.budget_paise !== undefined) budget = input.budget_paise;
  else if (input.budget !== undefined) budget = input.budget === null ? null : rupeesToPaise(input.budget);
  const allergens = input.allergens ?? (JSON.parse(current.allergens_json) as Allergen[]);

  ctx.db
    .transaction(() => {
      run(
        ctx.db,
        `UPDATE users SET display_name = @display_name, diet = @diet, allergens_json = @allergens_json,
                          allergen_mask = @allergen_mask, city = @city, address_line = @address_line,
                          address_lat = @lat, address_lng = @lng, budget_paise = @budget, updated_at = @now
          WHERE id = @id`,
        {
          id: userId,
          display_name: input.display_name ?? current.display_name,
          diet: input.diet ?? current.diet,
          allergens_json: JSON.stringify(allergens),
          allergen_mask: allergenMask(allergens),
          city,
          address_line: input.address_line ?? (cityChanged ? `${city} (city centre)` : current.address_line),
          lat,
          lng,
          budget,
          now: ctx.clock(),
        },
      );
    })
    .immediate();
  return getProfile(ctx, userId);
}

/**
 * POST /api/eval/token: creates a throwaway user with the requested profile and returns a bearer token.
 * "eggetarian" is normalised to "egg"; budget is in rupees and stored as budget_paise.
 */
export function issueEvalToken(ctx: ServiceContext, body: unknown): { token: string } {
  const input = parseInput(EvalTokenSchema, body);
  const center = CITY_CENTERS[input.city];
  const budgetPaise =
    input.budget_paise ?? (input.budget === undefined || input.budget === null ? null : rupeesToPaise(input.budget));
  const userId = insertUser(ctx, {
    email: `eval+${newId('usr').slice(4).toLowerCase()}@eval.twiggy.local`,
    displayName: input.display_name ?? `Eval user (${input.diet}, ${input.city})`,
    passwordHash: NO_LOGIN_PASSWORD_HASH,
    diet: input.diet,
    allergens: input.allergens,
    city: input.city,
    addressLine: input.address_line ?? `Eval address, ${input.city}`,
    lat: center.lat,
    lng: center.lng,
    budgetPaise,
  });
  return { token: issueSession(ctx, userId, 'eval').token };
}
