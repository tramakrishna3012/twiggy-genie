import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import { runGenieTurn } from './agent/loop.js';

export interface CreateBffAppOptions {
  commerceApiUrl?: string;
  mcpServerUrl?: string;
}

const ChatBodySchema = z.object({
  message: z.string().min(1).max(2000),
  conversation_id: z.string().min(1).max(100).optional(),
});

function extractBearer(req: Request): string | null {
  const auth = req.header('authorization');
  if (!auth) return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

async function proxyJsonOrSse(req: Request, res: Response, targetUrl: string) {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string' && !['host', 'connection', 'content-length'].includes(k.toLowerCase())) {
      headers[k] = v;
    }
  }

  const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
  const upstream = await fetch(targetUrl, {
    method: req.method,
    headers,
    ...(hasBody && req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
  });

  res.status(upstream.status);
  const contentType = upstream.headers.get('content-type') ?? '';
  if (contentType) res.setHeader('Content-Type', contentType);

  if (contentType.includes('text/event-stream') && upstream.body) {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    const reader = upstream.body.getReader();
    req.on('close', () => {
      reader.cancel().catch(() => {});
    });
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } finally {
      res.end();
    }
    return;
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.send(buf);
}

export function createBffApp(options: CreateBffAppOptions = {}): Express {
  const commerceApiUrl = (options.commerceApiUrl ?? process.env.COMMERCE_API_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
  const mcpServerUrl = (options.mcpServerUrl ?? process.env.MCP_SERVER_URL ?? 'http://127.0.0.1:4100/mcp').replace(/\/$/, '');

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.get(['/health', '/healthz'], (_req, res) => {
    res.json({ status: 'ok', service: 'genie-bff', commerce_api_url: commerceApiUrl, mcp_server_url: mcpServerUrl });
  });

  // Streaming Genie Chat endpoint (SSE)
  app.post('/api/chat', async (req, res) => {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing Bearer token' } });
      return;
    }

    const parsed = ChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: parsed.error.message } });
      return;
    }

    const conversationId = parsed.data.conversation_id ?? `conv_${token.slice(0, 12)}`;

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (ev: unknown) => {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    try {
      await runGenieTurn({
        conversationId,
        token,
        message: parsed.data.message,
        mcpUrl: mcpServerUrl,
        onEvent: writeEvent,
      });
    } catch (err) {
      writeEvent({
        type: 'error',
        message: err instanceof Error ? err.message : 'Genie turn failed',
      });
    } finally {
      res.end();
    }
  });

  // Proxy /mcp to MCP Server so a single gateway port works for evaluators & clients
  app.all('/mcp', async (req, res) => {
    try {
      await proxyJsonOrSse(req, res, mcpServerUrl);
    } catch (err) {
      res.status(502).json({ error: { code: 'UPSTREAM_ERROR', message: err instanceof Error ? err.message : 'MCP proxy failed' } });
    }
  });

  // Proxy all other /api/* and /v1/* routes to Commerce API
  app.use(['/api', '/v1'], async (req, res) => {
    try {
      const target = `${commerceApiUrl}${req.originalUrl}`;
      await proxyJsonOrSse(req, res, target);
    } catch (err) {
      res.status(502).json({ error: { code: 'UPSTREAM_ERROR', message: err instanceof Error ? err.message : 'Commerce proxy failed' } });
    }
  });

  return app;
}

export { detectLlmConfig } from './agent/llm.js';
