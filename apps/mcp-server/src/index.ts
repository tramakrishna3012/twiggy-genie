import { createMcpApp } from './app.js';

const port = Number(process.env.MCP_SERVER_PORT ?? 4100);
const host = process.env.MCP_SERVER_HOST ?? '127.0.0.1';
const commerceApiUrl = process.env.COMMERCE_API_URL ?? `http://127.0.0.1:${process.env.COMMERCE_API_PORT ?? 4000}`;

const app = createMcpApp({ commerceApiUrl });
app.listen(port, host, () => {
  console.log(`Twiggy MCP Server listening on http://${host}:${port}/mcp (upstream: ${commerceApiUrl})`);
});
