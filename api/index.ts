/**
 * Vercel serverless entry. vercel.json rewrites /api/*, /v1/*, /mcp and /health here (the original URL is
 * preserved), and the same unified Express app used on Docker/OCI handles them. The web UI is served by
 * Vercel's CDN from apps/web/dist.
 *
 * SQLite lives at /tmp/twiggy.db per function instance: seeded on cold start, not shared between
 * instances and not persisted across deploys. Good for demos; use Docker/OCI for durable data.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createUnifiedApp, type UnifiedApp } from '../apps/server/src/app.js';

let booting: Promise<UnifiedApp> | null = null;

function getUnifiedApp(): Promise<UnifiedApp> {
  booting ??= createUnifiedApp().catch((err: unknown) => {
    booting = null; // let the next request retry a failed cold start
    throw err;
  });
  return booting;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let unified: UnifiedApp;
  try {
    unified = await getUnifiedApp();
  } catch (err) {
    console.error('[vercel] unified app failed to start', err);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'BOOT_FAILED', message: 'Server failed to start; see function logs.' } }));
    return;
  }
  // Resolve only when the response is fully done, so streamed (SSE) responses are not cut short.
  await new Promise<void>((resolve) => {
    res.once('close', resolve);
    unified.app(req, res);
  });
}
