import { createBffApp } from './app.js';

const port = Number(process.env.GENIE_BFF_PORT ?? process.env.PORT ?? 4200);
const host = process.env.GENIE_BFF_HOST ?? '127.0.0.1';
const commerceApiUrl = process.env.COMMERCE_API_URL ?? `http://127.0.0.1:${process.env.COMMERCE_API_PORT ?? 4000}`;
const mcpServerUrl = process.env.MCP_SERVER_URL ?? `http://127.0.0.1:${process.env.MCP_SERVER_PORT ?? 4100}/mcp`;

const app = createBffApp({ commerceApiUrl, mcpServerUrl });
app.listen(port, host, () => {
  console.log(`Twiggy Genie BFF listening on http://${host}:${port} (commerce: ${commerceApiUrl}, mcp: ${mcpServerUrl})`);
});
