/**
 * Twiggy MCP Server Express app: stateless Streamable HTTP at /mcp with per-user Bearer auth.
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type Express, type Request, type Response } from 'express';
import { CommerceApiError, CommerceClient } from './commerceClient.js';
import { createMcpServer } from './server.js';

export interface CreateMcpAppOptions {
  commerceApiUrl?: string;
}

function extractBearerToken(req: Request): string | null {
  const auth = req.header('authorization');
  if (!auth) return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

export function createMcpApp(options: CreateMcpAppOptions = {}): Express {
  const commerceApiUrl = options.commerceApiUrl ?? process.env.COMMERCE_API_URL ?? 'http://127.0.0.1:4000';
  const client = new CommerceClient(commerceApiUrl);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.get(['/health', '/healthz'], (_req, res) => {
    res.json({ status: 'ok', service: 'mcp-server', commerce_api_url: commerceApiUrl });
  });

  const handleMcp = async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Missing Authorization: Bearer <token> header' },
      });
      return;
    }

    // Verify token against Commerce API before opening MCP transport
    try {
      await client.request(token, 'GET', '/v1/me');
    } catch (err) {
      if (err instanceof CommerceApiError && (err.status === 401 || err.status === 403)) {
        res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired bearer token' } });
        return;
      }
      res.status(502).json({
        error: { code: 'UPSTREAM_ERROR', message: err instanceof Error ? err.message : 'Commerce API unreachable' },
      });
      return;
    }

    const server = createMcpServer(token, client);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : 'MCP transport error' },
          id: null,
        });
      }
    }
  };

  app.post('/mcp', handleMcp);
  app.get('/mcp', (_req, res) => {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Stateless MCP server; use POST /mcp' } });
  });
  app.delete('/mcp', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  return app;
}
