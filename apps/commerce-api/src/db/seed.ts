/**
 * Idempotent seeder (DB_DESIGN.md TX9 / §8): dataset/twiggy_genie_v1 → SQLite.
 *
 * - Records are validated with zod first; then everything is upserted in ONE immediate transaction,
 *   so a bad row aborts the whole seed and re-running it is safe.
 * - price (₹) → price_paise (× 100); is_open/jain_friendly → 0/1; allergens → allergens_json + allergen_mask.
 * - Demo users: one per city, profile taken from the first intent for that city in intents.json.
 *
 * CLI: `npm run seed` (prints a dev bearer token per demo user).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  CITIES,
  CITY_CENTERS,
  DishRecordSchema,
  IntentProfileSchema,
  RestaurantRecordSchema,
  allergenMask,
  newId,
  rupeesToPaise,
  type City,
  type IntentProfile,
} from '@twiggy/shared';
import { loadConfig } from '../config.js';
import type { DB } from './connection.js';
import { openDatabase } from './connection.js';
import { one, run } from './statements.js';
import { hashPasswordSync, issueSession } from '../services/auth.js';
import { EventBus } from '../services/simulator.js';

export const DEMO_PASSWORD = 'twiggy-demo-123';

export interface SeedOptions {
  datasetDir?: string;
  /** Create one demo user per city (default true). */
  demoUsers?: boolean;
  now?: number;
}

export interface SeedResult {
  restaurants: number;
  dishes: number;
  demoUsers: { email: string; id: string; city: City; diet: string; allergens: string[] }[];
}

function readJson(file: string): unknown {
  const text = fs.readFileSync(file, 'utf8');
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

function parseRecords<S extends z.ZodType>(schema: S, data: unknown, label: string): z.output<S>[] {
  const parsed = z.array(schema).safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`Invalid ${label}: ${first?.path.join('.')} ${first?.message} (${parsed.error.issues.length} issue(s))`);
  }
  return parsed.data;
}

function demoProfiles(datasetDir: string): Map<City, IntentProfile> {
  const profiles = new Map<City, IntentProfile>();
  const file = path.join(datasetDir, 'intents.json');
  if (fs.existsSync(file)) {
    const intents = z.array(z.object({ profile: IntentProfileSchema })).safeParse(readJson(file));
    if (intents.success) {
      for (const { profile } of intents.data) if (!profiles.has(profile.city)) profiles.set(profile.city, profile);
    }
  }
  for (const city of CITIES) if (!profiles.has(city)) profiles.set(city, { city, diet: 'veg', allergens: [] });
  return profiles;
}

export function seedDatabase(db: DB, opts: SeedOptions = {}): SeedResult {
  const datasetDir = opts.datasetDir ?? loadConfig().datasetDir;
  const now = opts.now ?? Date.now();
  const restaurants = parseRecords(RestaurantRecordSchema, readJson(path.join(datasetDir, 'restaurants.json')), 'restaurants.json');
  const dishes = parseRecords(DishRecordSchema, readJson(path.join(datasetDir, 'dishes.json')), 'dishes.json');

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  const orphan = dishes.find((d) => !restaurantIds.has(d.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} references unknown restaurant ${orphan.restaurant_id}`);

  // Demo users: hash passwords (slow, scrypt) only for accounts that do not exist yet, before the transaction.
  const wantDemo = opts.demoUsers !== false;
  const profiles = wantDemo ? demoProfiles(datasetDir) : new Map<City, IntentProfile>();
  const pendingHashes = new Map<string, string>();
  for (const city of profiles.keys()) {
    const email = demoEmail(city);
    if (!one(db, 'SELECT 1 FROM users WHERE email = ?', email)) pendingHashes.set(email, hashPasswordSync(DEMO_PASSWORD));
  }

  const demoUsers: SeedResult['demoUsers'] = [];
  db.transaction(() => {
    for (const r of restaurants) {
      run(
        db,
        `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band, updated_at)
         VALUES (@id, @name, @city, @cuisine, @description, @lat, @lng, @rating, @open_hours, @is_open, @price_band, @now)
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, city = excluded.city, cuisine = excluded.cuisine, description = excluded.description,
           lat = excluded.lat, lng = excluded.lng, rating = excluded.rating, open_hours = excluded.open_hours,
           is_open = excluded.is_open, price_band = excluded.price_band, updated_at = excluded.updated_at`,
        { ...r, is_open: r.is_open ? 1 : 0, now },
      );
    }
    for (const d of dishes) {
      run(
        db,
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, allergen_mask,
                             price_paise, prep_minutes, rating, is_available)
         VALUES (@id, @restaurant_id, @name, @veg_type, @jain_friendly, @spice_level, @allergens_json, @allergen_mask,
                 @price_paise, @prep_minutes, @rating, 1)
         ON CONFLICT (id) DO UPDATE SET
           restaurant_id = excluded.restaurant_id, name = excluded.name, veg_type = excluded.veg_type,
           jain_friendly = excluded.jain_friendly, spice_level = excluded.spice_level,
           allergens_json = excluded.allergens_json, allergen_mask = excluded.allergen_mask,
           price_paise = excluded.price_paise, prep_minutes = excluded.prep_minutes, rating = excluded.rating`,
        {
          id: d.id,
          restaurant_id: d.restaurant_id,
          name: d.name,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly ? 1 : 0,
          spice_level: d.spice_level,
          allergens_json: JSON.stringify(d.allergens),
          allergen_mask: allergenMask(d.allergens),
          price_paise: rupeesToPaise(d.price),
          prep_minutes: d.prep_minutes,
          rating: d.rating,
        },
      );
    }
    for (const [city, p] of profiles) {
      const email = demoEmail(city);
      const center = CITY_CENTERS[city];
      run(
        db,
        `INSERT INTO users (id, email, display_name, password_hash, diet, allergens_json, allergen_mask, city,
                            address_line, address_lat, address_lng, created_at, updated_at)
         VALUES (@id, @email, @display_name, @password_hash, @diet, @allergens_json, @allergen_mask, @city,
                 @address_line, @lat, @lng, @now, @now)
         ON CONFLICT (email) DO UPDATE SET
           diet = excluded.diet, allergens_json = excluded.allergens_json, allergen_mask = excluded.allergen_mask,
           city = excluded.city`,
        {
          id: newId('usr'),
          email,
          display_name: `Demo ${city}`,
          password_hash: pendingHashes.get(email) ?? '!no-login', // ignored on conflict: existing passwords are kept
          diet: p.diet,
          allergens_json: JSON.stringify(p.allergens),
          allergen_mask: allergenMask(p.allergens),
          city,
          address_line: `${city} (city centre)`,
          lat: center.lat,
          lng: center.lng,
          now,
        },
      );
      const row = one<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', email)!;
      demoUsers.push({ email, id: row.id, city, diet: p.diet, allergens: p.allergens });
    }
  }).immediate();

  const count = (table: 'restaurants' | 'dishes') => one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n;
  return { restaurants: count('restaurants'), dishes: count('dishes'), demoUsers };
}

export function demoEmail(city: City): string {
  return `demo.${city.toLowerCase()}@twiggy.test`;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  try {
    const result = seedDatabase(db, { datasetDir: config.datasetDir });
    console.log(`Seeded ${result.restaurants} restaurants and ${result.dishes} dishes into ${config.dbPath}`);
    const ctx = { db, config, clock: Date.now, bus: new EventBus() };
    console.log(`\nDemo users (password: ${DEMO_PASSWORD}) with fresh dev bearer tokens:`);
    for (const u of result.demoUsers) {
      const { token } = issueSession(ctx, u.id, 'cli');
      console.log(`  ${u.city.padEnd(10)} ${u.diet.padEnd(7)} [${u.allergens.join(',') || '-'}]  ${u.email}\n    Authorization: Bearer ${token}`);
    }
  } finally {
    db.close();
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
