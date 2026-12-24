/** Environment configuration (SYSTEM_DESIGN.md §9.5, plus the names used in .env.example). */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIRMATION_TTL_MS,
  DEFAULT_DELIVERY_FEE_PAISE,
  DEFAULT_GST_PCT,
  DEFAULT_MAX_DELIVERY_KM,
  DEFAULT_SESSION_TTL_MS,
  HIGH_VALUE_THRESHOLD_PAISE,
} from '@twiggy/shared';

/** Repository root (apps/commerce-api/src → ../../..). */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface CommerceConfig {
  nodeEnv: string;
  host: string;
  port: number;
  dbPath: string;
  datasetDir: string;
  deliveryFeePaise: number;
  gstPct: number;
  /** Fixed at ₹2,000 because the DB CHECK hard-codes it. */
  highValueThresholdPaise: number;
  maxDeliveryKm: number;
  enforceOpenHours: boolean;
  confirmationTtlMs: number;
  sessionTtlMs: number;
  simTickMs: number;
  simAcceptSeconds: number;
  simKitchenStartSeconds: number;
  simSecondsPerMinute: number;
  expirySweepMs: number;
  evalTokensEnabled: boolean;
  devRoutesEnabled: boolean;
  autoSeed: boolean;
  loginRateLimitPerMin: number;
}

type Env = Record<string, string | undefined>;

function pick(env: Env, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = env[n];
    if (v !== undefined && v.trim() !== '') return v.trim();
  }
  return undefined;
}

function num(env: Env, def: number, opts: { min?: number; max?: number; int?: boolean }, ...names: string[]): number {
  const raw = pick(env, ...names);
  if (raw === undefined) return def;
  const v = Number(raw);
  const bad =
    !Number.isFinite(v) ||
    (opts.int && !Number.isInteger(v)) ||
    (opts.min !== undefined && v < opts.min) ||
    (opts.max !== undefined && v > opts.max);
  if (bad) throw new Error(`Invalid value for ${names[0]}: ${raw}`);
  return v;
}

function bool(env: Env, def: boolean, ...names: string[]): boolean {
  const raw = pick(env, ...names);
  if (raw === undefined) return def;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  throw new Error(`Invalid boolean for ${names[0]}: ${raw}`);
}

const fromRoot = (p: string): string => (path.isAbsolute(p) || p === ':memory:' ? p : path.resolve(REPO_ROOT, p));

export function loadConfig(env: Env = process.env, overrides: Partial<CommerceConfig> = {}): CommerceConfig {
  const nodeEnv = pick(env, 'NODE_ENV') ?? 'development';
  const production = nodeEnv === 'production';

  const threshold = num(env, HIGH_VALUE_THRESHOLD_PAISE, { int: true }, 'HIGH_VALUE_THRESHOLD_PAISE');
  if (threshold !== HIGH_VALUE_THRESHOLD_PAISE) {
    throw new Error(`HIGH_VALUE_THRESHOLD_PAISE must be ${HIGH_VALUE_THRESHOLD_PAISE} (it mirrors a database CHECK constraint)`);
  }

  const ttlSeconds = pick(env, 'CONFIRMATION_TTL_SECONDS');
  const confirmationTtlMs =
    ttlSeconds !== undefined
      ? num(env, 600, { min: 10, max: 86_400, int: true }, 'CONFIRMATION_TTL_SECONDS') * 1000
      : num(env, DEFAULT_CONFIRMATION_TTL_MS, { min: 10_000, max: 86_400_000, int: true }, 'CONFIRMATION_TTL_MS');

  const config: CommerceConfig = {
    nodeEnv,
    host: pick(env, 'COMMERCE_API_HOST') ?? '127.0.0.1',
    port: num(env, 4000, { min: 0, max: 65_535, int: true }, 'COMMERCE_API_PORT'),
    dbPath: fromRoot(pick(env, 'DB_PATH', 'DATABASE_PATH') ?? 'data/twiggy.db'),
    datasetDir: fromRoot(pick(env, 'DATASET_DIR') ?? 'dataset/twiggy_genie_v1'),
    deliveryFeePaise: num(env, DEFAULT_DELIVERY_FEE_PAISE, { min: 0, max: 100_000, int: true }, 'DELIVERY_FEE_PAISE'),
    gstPct: num(env, DEFAULT_GST_PCT, { min: 0, max: 50 }, 'GST_PCT'),
    highValueThresholdPaise: HIGH_VALUE_THRESHOLD_PAISE,
    maxDeliveryKm: num(env, DEFAULT_MAX_DELIVERY_KM, { min: 0.1, max: 500 }, 'MAX_DELIVERY_KM'),
    enforceOpenHours: bool(env, false, 'ENFORCE_OPEN_HOURS'),
    confirmationTtlMs,
    sessionTtlMs: num(env, DEFAULT_SESSION_TTL_MS, { min: 60_000, int: true }, 'SESSION_TTL_MS'),
    simTickMs: num(env, 1000, { min: 50, max: 60_000, int: true }, 'SIM_TICK_MS', 'SIMULATOR_TICK_MS'),
    simAcceptSeconds: num(env, 5, { min: 0, max: 3600 }, 'SIM_ACCEPT_SECONDS'),
    simKitchenStartSeconds: num(env, 5, { min: 0, max: 3600 }, 'SIM_KITCHEN_START_SECONDS'),
    simSecondsPerMinute: num(env, 1, { min: 0.01, max: 60 }, 'SIM_SECONDS_PER_MINUTE'),
    expirySweepMs: num(env, 30_000, { min: 1000, int: true }, 'CONFIRMATION_SWEEP_MS'),
    evalTokensEnabled: bool(env, !production, 'EVAL_TOKENS_ENABLED'),
    devRoutesEnabled: !production && bool(env, true, 'DEV_ROUTES_ENABLED'),
    autoSeed: bool(env, true, 'AUTO_SEED'),
    loginRateLimitPerMin: num(env, 10, { min: 1, int: true }, 'LOGIN_RATE_LIMIT_PER_MIN'),
  };
  return { ...config, ...overrides };
}
