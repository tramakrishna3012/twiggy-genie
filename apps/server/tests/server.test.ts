import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDatabase } from '@twiggy/commerce-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUnifiedApp, resolveDbPath, resolveTrustProxy, type UnifiedApp } from '../src/app.js';

const silent = { log() {}, warn() {}, error() {} };
const savedProvider = process.env.LLM_PROVIDER;

let unified: UnifiedApp;
let db: ReturnType<typeof openDatabase>;
let server: Server;
let baseUrl: string;
let webDir: string;

async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

beforeAll(async () => {
  process.env.LLM_PROVIDER = 'deterministic';
  webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-web-'));
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Twiggy Genie</title><div id="root"></div>');
  fs.mkdirSync(path.join(webDir, 'assets'));
  fs.writeFileSync(path.join(webDir, 'assets', 'app-abc123.js'), 'console.log("genie")');

  db = openDatabase(':memory:');
  unified = await createUnifiedApp({ db, webDistDir: webDir, startSimulator: false, logger: silent });
  server = unified.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (savedProvider === undefined) delete process.env.LLM_PROVIDER;
  else process.env.LLM_PROVIDER = savedProvider;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await unified.close();
  db.close();
  fs.rmSync(webDir, { recursive: true, force: true });
});

describe('configuration helpers', () => {
  it('resolves the SQLite path from DB_PATH, DATABASE_PATH, then /tmp on Vercel', () => {
    expect(resolveDbPath({ DB_PATH: '/data/a.db', DATABASE_PATH: '/data/b.db' })).toBe('/data/a.db');
    expect(resolveDbPath({ DATABASE_PATH: '/data/b.db' })).toBe('/data/b.db');
    expect(resolveDbPath({ VERCEL: '1' })).toBe('/tmp/twiggy.db');
    expect(resolveDbPath({ VERCEL: '1', DB_PATH: '/mnt/x.db' })).toBe('/mnt/x.db');
    expect(resolveDbPath({})).toBeUndefined();
  });

  it('parses TRUST_PROXY', () => {
    expect(resolveTrustProxy({})).toBe('loopback');
    expect(resolveTrustProxy({ VERCEL: '1' })).toBe(true);
    expect(resolveTrustProxy({ TRUST_PROXY: 'loopback,uniquelocal' })).toBe('loopback,uniquelocal');
    expect(resolveTrustProxy({ TRUST_PROXY: '1' })).toBe(1);
    expect(resolveTrustProxy({ TRUST_PROXY: 'false' })).toBe(false);
  });
});

describe('unified single-port server', () => {
  it('seeds an empty database on startup and reports health', async () => {
    expect(unified.seeded).toBe(true);
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: 'ok', service: 'twiggy-genie', genie_mode: 'deterministic', web_ui: true });
    expect(body.restaurants).toBeGreaterThan(0);
    expect(body.dishes).toBeGreaterThan(0);

    expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
  });

  it('does not re-seed a populated database', async () => {
    const again = await createUnifiedApp({ db, webDistDir: webDir, startSimulator: false, logger: silent });
    expect(again.seeded).toBe(false);
    await again.close();
  });

  it('serves the web UI with SPA fallback and long-lived caching for hashed assets', async () => {
    const root = await fetch(`${baseUrl}/`);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('<title>Twiggy Genie</title>');

    const deepLink = await fetch(`${baseUrl}/orders/ord_123`, { headers: { Accept: 'text/html' } });
    expect(deepLink.status).toBe(200);
    expect(await deepLink.text()).toContain('<div id="root">');

    const asset = await fetch(`${baseUrl}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toContain('immutable');
  });

  it('routes /api/* and /v1/* to the Commerce API (JSON 404s, never the SPA)', async () => {
    const missing = await fetch(`${baseUrl}/api/definitely-not-a-route`, { headers: { Accept: 'text/html' } });
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/json');

    const unauth = await fetch(`${baseUrl}/v1/me`);
    expect(unauth.status).toBe(401);

    const token = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const me = await fetch(`${baseUrl}/v1/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { diet: string } }).user.diet).toBe('veg');
  });

  it('exposes the MCP server on /mcp of the same port (with CORS for browser clients)', async () => {
    const noAuth = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(noAuth.status).toBe(401);

    const preflight = await fetch(`${baseUrl}/mcp`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');

    const token = await evalToken({ diet: 'veg', allergens: [], city: 'Delhi', budget: 500 });
    const client = new Client({ name: 'unified-server-test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['search_restaurants', 'preview_order', 'place_order']));
    } finally {
      await client.close();
    }
  });

  it('runs a Genie chat turn end-to-end (BFF → MCP → Commerce over the internal loopback)', async () => {
    const token = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
        conversation_id: 'conv_unified',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const events = (await res.text())
      .split('\n\n')
      .filter((c) => c.startsWith('data: '))
      .map((c) => JSON.parse(c.slice(6)) as { type: string; tool_calls?: Array<{ name: string }> });
    expect(events.some((e) => e.type === 'confirmation_required')).toBe(true);
    const done = events.find((e) => e.type === 'done');
    expect(done?.tool_calls?.map((t) => t.name)).toEqual(expect.arrayContaining(['get_profile', 'preview_order']));
  });

  it('returns JSON 404 for unknown non-GET routes', async () => {
    const res = await fetch(`${baseUrl}/nope`, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });
});
