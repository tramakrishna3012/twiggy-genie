/**
 * Twiggy Commerce API: Express app factory.
 *
 *   const app = createCommerceApp(db);           // db must be migrated (see openDatabase)
 *   app.listen(4000);
 *   app.ctx.simulator.tick();                     // drive the lifecycle manually (tests)
 */
import express, { type Express } from 'express';
import { loadConfig, type CommerceConfig } from './config.js';
import type { ServiceContext } from './context.js';
import type { DB } from './db/connection.js';
import { SCHEMA_VERSION, sqliteVersion } from './db/schema.js';
import { one } from './db/statements.js';
import { errorHandler, notFoundHandler } from './http/errors.js';
import { requestId, securityHeaders } from './http/middleware.js';
import { buildRouter } from './routes.js';
import { EventBus, OrderSimulator } from './services/simulator.js';

export interface CreateCommerceAppOptions {
  config?: Partial<CommerceConfig>;
  /** Injectable clock (epoch ms). Defaults to Date.now. */
  clock?: () => number;
  bus?: EventBus;
  /** Start the background simulator ticker (default false; index.ts turns it on). */
  startSimulator?: boolean;
}

export interface CommerceContext extends ServiceContext {
  simulator: OrderSimulator;
}

export type CommerceApp = Express & { ctx: CommerceContext };

export function createCommerceApp(db: DB, options: CreateCommerceAppOptions = {}): CommerceApp {
  const config: CommerceConfig = { ...loadConfig(), ...options.config };
  const services: ServiceContext = { db, config, clock: options.clock ?? Date.now, bus: options.bus ?? new EventBus() };
  const simulator = new OrderSimulator(services);
  const ctx: CommerceContext = { ...services, simulator };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(requestId);
  app.use(securityHeaders);
  app.use(express.json({ limit: '64kb' }));

  const health = (_req: express.Request, res: express.Response) => {
    const userVersion = db.pragma('user_version', { simple: true }) as number;
    const counts = one<{ restaurants: number; dishes: number }>(
      db,
      'SELECT (SELECT COUNT(*) FROM restaurants) AS restaurants, (SELECT COUNT(*) FROM dishes) AS dishes',
    )!;
    const ready = userVersion === SCHEMA_VERSION;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ok' : 'migrations_pending',
      service: 'commerce-api',
      sqlite_version: sqliteVersion(db),
      schema_version: userVersion,
      simulator_running: simulator.running,
      ...counts,
    });
  };
  app.get(['/health', '/healthz', '/readyz'], health);

  app.use(['/v1', '/api'], buildRouter(services, simulator));
  app.use(notFoundHandler);
  app.use(errorHandler({ production: config.nodeEnv === 'production' }));

  if (options.startSimulator) simulator.start();
  return Object.assign(app, { ctx });
}

export { loadConfig } from './config.js';
export type { CommerceConfig } from './config.js';
export { openDatabase } from './db/connection.js';
export { seedDatabase } from './db/seed.js';
