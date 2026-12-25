/**
 * Twiggy Genie unified server: one Express app, one port.
 *
 *   POST /api/chat        Genie BFF (SSE agent loop: LLM or deterministic, over MCP)
 *   /mcp                  MCP Streamable HTTP server (Bearer auth; Claude Desktop, Cursor, MCP Inspector)
 *   /api/*, /v1/*         Commerce API (auth, catalog, cart, orders, SSE order events)
 *   /health, /readyz      liveness (DB query) and readiness (migrations applied)
 *   everything else       apps/web/dist, with SPA fallback to index.html
 *
 * The BFF reaches MCP, and MCP reaches Commerce, over HTTP (the architecture under evaluation). Here
 * those hops go to a private 127.0.0.1:<ephemeral> listener serving this same app, so they stay
 * on-box and behave identically on a VM, in Docker and inside a Vercel function instance.
 *
 *   const { app } = await createUnifiedApp();
 *   app.listen(3000);
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import {
  createCommerceApp,
  loadConfig,
  openDatabase,
  seedDatabase,
  type CommerceApp,
  type CommerceConfig,
} from '@twiggy/commerce-api';
import { createBffApp, detectLlmConfig } from '@twiggy/genie-bff';
import { createMcpApp } from '@twiggy/mcp-server';

/** Repository root (apps/server/src → ../../..). */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

type Env = Record<string, string | undefined>;
type Database = ReturnType<typeof openDatabase>;
type Logger = Pick<Console, 'log' | 'warn' | 'error'>;

export interface UnifiedAppOptions {
  /** Environment to read configuration from (default process.env). */
  env?: Env;
  /** Use an already-open, migrated database instead of opening DB_PATH (tests). The caller closes it. */
  db?: Database;
  /** Run the order lifecycle simulator (default true). */
  startSimulator?: boolean;
  /** Built web UI directory (default WEB_DIST_DIR or apps/web/dist). Ignored when it has no index.html. */
  webDistDir?: string;
  /** Base URL the BFF and MCP server use to reach this app. Default: a private loopback listener. */
  internalBaseUrl?: string;
  logger?: Logger;
}

export interface UnifiedApp {
  app: Express;
  db: Database;
  commerce: CommerceApp;
  config: CommerceConfig;
  /** True when the database was empty and got seeded during startup. */
  seeded: boolean;
  internalBaseUrl: string;
  webDistDir: string | null;
  /** Stops the simulator and the loopback listener, and closes the database unless it was injected. */
  close(): Promise<void>;
}

/** DB_PATH, then DATABASE_PATH, then /tmp/twiggy.db on Vercel (the only writable path); otherwise the commerce default. */
export function resolveDbPath(env: Env): string | undefined {
  const explicit = env.DB_PATH?.trim() || env.DATABASE_PATH?.trim();
  if (explicit) return explicit;
  if (env.VERCEL === '1') return '/tmp/twiggy.db';
  return undefined;
}

/** TRUST_PROXY → Express "trust proxy": true/false, a hop count, or a comma list (e.g. "loopback,uniquelocal"). */
export function resolveTrustProxy(env: Env): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw) return env.VERCEL === '1' ? true : 'loopback';
  if (/^(true|yes|on)$/i.test(raw)) return true;
  if (/^(false|no|off)$/i.test(raw)) return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

const API_PATH = /^\/(?:api|v1)(?:\/|$)/;

/**
 * Hands the request to a sub-app without stripping the path (the sub-apps own their full route
 * prefixes). If the sub-app passes it on, request/response prototypes are restored first, as
 * Express does for mounted apps.
 */
function delegate(sub: Express): RequestHandler {
  const handle = sub as unknown as (req: unknown, res: unknown, next: (err?: unknown) => void) => void;
  return (req, res, next) => {
    const reqProto = Object.getPrototypeOf(req) as object;
    const resProto = Object.getPrototypeOf(res) as object;
    handle(req, res, (err?: unknown) => {
      Object.setPrototypeOf(req, reqProto);
      Object.setPrototypeOf(res, resProto);
      next(err);
    });
  };
}

/** Browser-based MCP clients send Authorization (never cookies), so a wildcard origin is safe here. */
function mcpCors(allowOrigin: string): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', allowOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Mcp-Protocol-Version');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

function findWebDist(candidate: string): string | null {
  return fs.existsSync(path.join(candidate, 'index.html')) ? candidate : null;
}

export async function createUnifiedApp(options: UnifiedAppOptions = {}): Promise<UnifiedApp> {
  const env = options.env ?? process.env;
  const log = options.logger ?? console;

  const dbPath = resolveDbPath(env);
  const config = loadConfig(dbPath ? { ...env, DB_PATH: dbPath } : env);
  const db = options.db ?? openDatabase(config.dbPath); // creates the parent dir and applies migrations

  let seeded = false;
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM restaurants').get() as { n: number };
  if (n === 0 && config.autoSeed) {
    const result = seedDatabase(db, { datasetDir: config.datasetDir });
    seeded = true;
    log.log(`[server] seeded ${result.restaurants} restaurants and ${result.dishes} dishes`);
  }

  const trustProxy = resolveTrustProxy(env);
  const commerce = createCommerceApp(db, { config, startSimulator: options.startSimulator ?? true });
  commerce.set('trust proxy', trustProxy);

  // Private loopback listener for BFF → MCP → Commerce hops. It dispatches to `app` once it exists.
  let dispatch: http.RequestListener = (_req, res) => {
    res.statusCode = 503;
    res.end();
  };
  let loopback: http.Server | null = null;
  let internalBaseUrl = options.internalBaseUrl?.replace(/\/+$/, '');
  if (!internalBaseUrl) {
    const server = http.createServer((req, res) => dispatch(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    server.unref();
    loopback = server;
    internalBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const mcp = createMcpApp({ commerceApiUrl: internalBaseUrl });
  const bff = createBffApp({ commerceApiUrl: internalBaseUrl, mcpServerUrl: `${internalBaseUrl}/mcp` });

  const webDistDir = findWebDist(options.webDistDir ?? env.WEB_DIST_DIR ?? path.join(REPO_ROOT, 'apps/web/dist'));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  app.get(['/health', '/healthz'], (_req, res) => {
    try {
      const counts = db
        .prepare('SELECT (SELECT COUNT(*) FROM restaurants) AS restaurants, (SELECT COUNT(*) FROM dishes) AS dishes')
        .get() as { restaurants: number; dishes: number };
      const llm = detectLlmConfig(env);
      res.json({
        status: 'ok',
        service: 'twiggy-genie',
        genie_mode: llm ? 'llm' : 'deterministic',
        llm: llm ? { provider: llm.provider, model: llm.model } : null,
        simulator_running: commerce.ctx.simulator.running,
        web_ui: Boolean(webDistDir),
        ...counts,
      });
    } catch (err) {
      res.status(503).json({ status: 'error', message: err instanceof Error ? err.message : 'health check failed' });
    }
  });
  app.get('/readyz', delegate(commerce));

  app.post('/api/chat', delegate(bff));
  app.use('/mcp', mcpCors(env.MCP_CORS_ORIGIN?.trim() || '*'));
  app.all('/mcp', delegate(mcp));
  const commerceHandler = delegate(commerce);
  app.use((req, res, next) => (API_PATH.test(req.path) ? commerceHandler(req, res, next) : next()));

  if (webDistDir) {
    const indexHtml = path.join(webDistDir, 'index.html');
    app.use(
      express.static(webDistDir, {
        index: false,
        setHeaders: (res, filePath) => {
          const hashedAsset = filePath.includes(`${path.sep}assets${path.sep}`);
          res.setHeader('Cache-Control', hashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
          res.setHeader('X-Content-Type-Options', 'nosniff');
        },
      }),
    );
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.accepts('html')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(indexHtml);
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        service: 'twiggy-genie',
        message: 'Web UI is not built (run `npm run build`). API endpoints are live.',
        endpoints: { chat: 'POST /api/chat', mcp: '/mcp', api: ['/api', '/v1'], health: '/health' },
      });
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` } });
  });
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    log.error('[server] unhandled error', err);
    if (res.headersSent) return;
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  };
  app.use(onError);

  dispatch = app;

  return {
    app,
    db,
    commerce,
    config,
    seeded,
    internalBaseUrl,
    webDistDir,
    async close() {
      commerce.ctx.simulator.stop();
      if (loopback) {
        const server = loopback;
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (!options.db) db.close();
    },
  };
}
