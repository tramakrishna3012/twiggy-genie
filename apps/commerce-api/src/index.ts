/** Commerce API entrypoint: open + migrate the DB, auto-seed if empty, start HTTP and the simulator. */
import { createCommerceApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { sqliteVersion } from './db/schema.js';
import { seedDatabase } from './db/seed.js';

function main(): void {
  const config = loadConfig();
  const db = openDatabase(config.dbPath); // asserts SQLite >= 3.38 and applies migrations

  const { n } = db.prepare('SELECT COUNT(*) AS n FROM restaurants').get() as { n: number };
  if (n === 0 && config.autoSeed) {
    const seeded = seedDatabase(db, { datasetDir: config.datasetDir });
    console.log(`[commerce-api] seeded ${seeded.restaurants} restaurants, ${seeded.dishes} dishes`);
  }

  const app = createCommerceApp(db, { config, startSimulator: true });
  const server = app.listen(config.port, config.host, (err?: Error) => {
    if (err) {
      console.error('[commerce-api] failed to listen', err);
      process.exit(1);
    }
    console.log(`[commerce-api] listening on http://${config.host}:${config.port} (SQLite ${sqliteVersion(db)}, db ${config.dbPath})`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[commerce-api] ${signal}: shutting down`);
    app.ctx.simulator.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeAllConnections();
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

try {
  main();
} catch (err) {
  console.error('[commerce-api] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
}
