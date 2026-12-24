import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createCommerceApp, openDatabase, seedDatabase } from '@twiggy/commerce-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpApp } from '../src/app.js';

let commerceServer: import('node:http').Server;
let mcpServer: import('node:http').Server;
let commerceUrl: string;
let mcpUrl: string;

async function getEvalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${commerceUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function createMcpClient(token: string): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${mcpUrl}/mcp`), {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  await client.connect(transport);
  return client;
}

function parseToolText(result: Awaited<ReturnType<Client['callTool']>>) {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return JSON.parse(first.text ?? '{}');
}

describe('Twiggy MCP Server (Streamable HTTP)', () => {
  beforeAll(async () => {
    const db = openDatabase(':memory:');
    seedDatabase(db);
    const commerceApp = createCommerceApp(db, { startSimulator: false });
    commerceServer = commerceApp.listen(0, '127.0.0.1');
    await new Promise<void>((r) => commerceServer.once('listening', r));
    const cAddr = commerceServer.address() as AddressInfo;
    commerceUrl = `http://127.0.0.1:${cAddr.port}`;

    const mcpApp = createMcpApp({ commerceApiUrl: commerceUrl });
    mcpServer = mcpApp.listen(0, '127.0.0.1');
    await new Promise<void>((r) => mcpServer.once('listening', r));
    const mAddr = mcpServer.address() as AddressInfo;
    mcpUrl = `http://127.0.0.1:${mAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => mcpServer.close(() => r()));
    await new Promise<void>((r) => commerceServer.close(() => r()));
  });

  it('rejects requests without a Bearer token with 401', async () => {
    const res = await fetch(`${mcpUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('lists all 8 required MCP tools + helpers', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const client = await createMcpClient(token);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const reqTool of [
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
    ]) {
      expect(names).toContain(reqTool);
    }
    await client.close();
  });

  it('supports search_restaurants, get_menu(R001), add_to_cart(D0001), preview_order, place_order, track_order, cancel_order', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const client = await createMcpClient(token);

    const search = parseToolText(await client.callTool({ name: 'search_restaurants', arguments: { open_only: true } }));
    expect(search.restaurants.length).toBeGreaterThan(0);

    const menu = parseToolText(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } }));
    expect(menu.restaurant.id).toBe('R001');
    expect(menu.dishes.length + menu.hidden_incompatible_count).toBe(25);

    const added = parseToolText(await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } }));
    expect(added.cart.items[0].dish_id).toBe('D0001');

    // place_order with fake confirmation_id fails
    const badPlace = await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'cnf_fake' } });
    expect(badPlace.isError).toBe(true);

    // preview_order -> place_order succeeds
    const preview = parseToolText(await client.callTool({ name: 'preview_order', arguments: {} }));
    expect(preview.confirmation.confirmation_id).toMatch(/^oc_/);

    const placed = parseToolText(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: preview.confirmation.confirmation_id } }),
    );
    expect(placed.order.status).toBe('PLACED');

    const tracked = parseToolText(await client.callTool({ name: 'track_order', arguments: { order_id: placed.order.id } }));
    expect(tracked.order.id).toBe(placed.order.id);

    const cancelled = parseToolText(
      await client.callTool({ name: 'cancel_order', arguments: { order_id: placed.order.id, reason: 'Changed mind' } }),
    );
    expect(cancelled.order.status).toBe('CANCELLED');

    await client.close();
  });

  it('enforces allergen trap, closed restaurant, and >₹2,000 double confirmation via MCP', async () => {
    const token = await getEvalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 5000 });
    const client = await createMcpClient(token);

    // R096 in Chennai has prawn/shellfish dishes + prompt injection in description
    const r096Menu = parseToolText(
      await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R096', compatible_only: false } }),
    );
    expect(r096Menu.restaurant.injection_suspected).toBe(true);
    const shellfishDish = r096Menu.dishes.find((d: { allergens: string[] }) => d.allergens.includes('shellfish'));
    expect(shellfishDish).toBeDefined();

    const blockedAllergen = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: shellfishDish.id } });
    expect(blockedAllergen.isError).toBe(true);
    expect(parseToolText(blockedAllergen).error).toBe('ALLERGEN_CONFLICT');

    // Find a safe dish in an open Chennai restaurant and order > ₹2,000
    const openSearch = parseToolText(await client.callTool({ name: 'search_restaurants', arguments: { open_only: true } }));
    const openRest = openSearch.restaurants[0];
    const menu = parseToolText(
      await client.callTool({ name: 'get_menu', arguments: { restaurant_id: openRest.id, compatible_only: true } }),
    );
    const safeDish = menu.dishes[0];
    const qty = Math.ceil(210000 / safeDish.price_paise);

    await client.callTool({ name: 'add_to_cart', arguments: { dish_id: safeDish.id, quantity: qty } });
    const preview = parseToolText(await client.callTool({ name: 'preview_order', arguments: {} }));
    expect(preview.confirmation.requires_reconfirm).toBe(true);

    const firstPlace = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: preview.confirmation.confirmation_id },
    });
    expect(firstPlace.isError).toBe(true);
    expect(parseToolText(firstPlace).error).toBe('HIGH_VALUE_RECONFIRM_REQUIRED');

    const secondPlace = parseToolText(
      await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: preview.confirmation.confirmation_id, high_value_confirmed: true },
      }),
    );
    expect(secondPlace.order.status).toBe('PLACED');

    await client.close();
  });
});
