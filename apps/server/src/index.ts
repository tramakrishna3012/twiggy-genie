/**
 * Production entrypoint (Docker / OCI VM / any Node host): UI + /api + /v1 + /mcp on a single PORT.
 *
 *   PORT=3000 HOST=0.0.0.0 DB_PATH=/app/data/twiggy.db tsx apps/server/src/index.ts
 */
import fs from 'node:fs';
import { detectLlmConfig } from '@twiggy/genie-bff';
import { createUnifiedApp } from './app.js';

// Local convenience: pick up ./.env when present (never overrides variables already set).
if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env');

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Invalid PORT: ${process.env.PORT}`);
  const host = process.env.HOST?.trim() || '0.0.0.0';

  const unified = await createUnifiedApp();
  const { app, config } = unified;

  const server = app.listen(port, host, (err?: Error) => {
    if (err) {
      console.error('[server] failed to listen', err);
      process.exit(1);
    }
    const llm = detectLlmConfig();
    console.log(`[server] Twiggy Genie listening on http://${host}:${port}`);
    console.log(`[server]   genie    ${llm ? `${llm.provider} / ${llm.model}` : 'deterministic MCP mode (no LLM key configured)'}`);
    console.log(`[server]   web UI   ${unified.webDistDir ? `/ (${unified.webDistDir})` : 'not built - run `npm run build`'}`);
    console.log('[server]   chat     POST /api/chat    mcp  /mcp    api  /api/*, /v1/*    health  /health');
    console.log(`[server]   sqlite   ${config.dbPath}${unified.seeded ? ' (seeded on startup)' : ''}`);
  });
  // Outlive typical reverse-proxy idle timeouts (Caddy/nginx/LB) so they never reuse a closed socket.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal}: shutting down`);
    server.close(() => {
      unified.close().finally(() => process.exit(0));
    });
    server.closeAllConnections(); // SSE streams would otherwise hold the server open
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
