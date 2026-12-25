import type { AddressInfo } from 'node:net';
import { createCommerceApp, openDatabase, seedDatabase } from '@twiggy/commerce-api';
import { createMcpApp } from '@twiggy/mcp-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  OPENCODE_FREE_MODELS,
  OPENROUTER_DEFAULT_MODEL,
  OPENROUTER_FALLBACK_MODEL,
  callLlmStep,
  clearExhaustedModels,
  detectLlmConfig,
  parseToolArguments,
} from '../src/agent/llm.js';
import { clearConversations } from '../src/agent/loop.js';
import { createBffApp } from '../src/app.js';

let commerceServer: import('node:http').Server;
let mcpServer: import('node:http').Server;
let bffServer: import('node:http').Server;
let bffUrl: string;

const realFetch = globalThis.fetch.bind(globalThis);

const LLM_ENV_KEYS = [
  'LLM_PROVIDER',
  'LLM_MODEL',
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'PUBLIC_BASE_URL',
  'LLM_MAX_RETRIES',
  'LLM_TIMEOUT_MS',
] as const;
type LlmEnvKey = (typeof LLM_ENV_KEYS)[number];
const savedEnv = Object.fromEntries(LLM_ENV_KEYS.map((k) => [k, process.env[k]]));

function setLlmEnv(values: Partial<Record<LlmEnvKey, string>>): void {
  for (const k of LLM_ENV_KEYS) delete process.env[k];
  Object.assign(process.env, values);
}

async function getEvalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${bffUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function sendChat(token: string, message: string, conversationId: string) {
  const res = await fetch(`${bffUrl}/api/chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message, conversation_id: conversationId }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const events = raw
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => JSON.parse(chunk.slice(6)));
  const done = events.find((e) => e.type === 'done');
  return { events, done };
}

interface CapturedLlmCall {
  url: string;
  headers: Headers;
  body: Record<string, any>;
}

/** Intercepts fetches to one LLM endpoint; everything else (BFF, MCP, Commerce) hits the real servers. */
function mockLlmEndpoint(prefix: string, respond: (call: CapturedLlmCall, index: number) => Response): CapturedLlmCall[] {
  const calls: CapturedLlmCall[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(prefix)) return realFetch(input, init);
    const call = { url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) };
    calls.push(call);
    return respond(call, calls.length - 1);
  });
  return calls;
}

const OPENROUTER = 'https://openrouter.ai/api/v1/';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function completion(message: Record<string, unknown>): Response {
  return json({
    id: 'gen-test',
    model: OPENROUTER_DEFAULT_MODEL,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: null, ...message } }],
  });
}

const toolNames = (entries: Array<{ name: string }>) => entries.map((e) => e.name);

beforeAll(async () => {
  clearConversations();

  const db = openDatabase(':memory:');
  seedDatabase(db);
  const cApp = createCommerceApp(db, { startSimulator: false });
  commerceServer = cApp.listen(0, '127.0.0.1');
  await new Promise<void>((r) => commerceServer.once('listening', r));
  const cUrl = `http://127.0.0.1:${(commerceServer.address() as AddressInfo).port}`;

  const mApp = createMcpApp({ commerceApiUrl: cUrl });
  mcpServer = mApp.listen(0, '127.0.0.1');
  await new Promise<void>((r) => mcpServer.once('listening', r));
  const mUrl = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}/mcp`;

  const bApp = createBffApp({ commerceApiUrl: cUrl, mcpServerUrl: mUrl });
  bffServer = bApp.listen(0, '127.0.0.1');
  await new Promise<void>((r) => bffServer.once('listening', r));
  bffUrl = `http://127.0.0.1:${(bffServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const k of LLM_ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await new Promise<void>((r) => bffServer.close(() => r()));
  await new Promise<void>((r) => mcpServer.close(() => r()));
  await new Promise<void>((r) => commerceServer.close(() => r()));
});

describe('Genie BFF Agent Loop (deterministic MCP mode)', () => {
  beforeEach(() => setLlmEnv({ LLM_PROVIDER: 'deterministic' }));

  it('asks one clarifying question for ambiguous requests', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Delhi', budget: 500 });
    const { done } = await sendChat(token, 'something nice', 'conv_ambig');
    expect(done.reply).toMatch(/\?/);
    expect(done.tool_calls.some((t: { name: string }) => t.name === 'place_order')).toBe(false);
  });

  it('handles intent 1, multi-turn edit ("make it two"), preview, and explicit "yes" confirmation', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const conv = 'conv_intent1';

    const t1 = await sendChat(
      token,
      'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      conv,
    );
    expect(t1.events.some((e) => e.type === 'confirmation_required')).toBe(true);
    expect(t1.done.tool_calls.some((t: { name: string }) => t.name === 'place_order')).toBe(false);

    const t2 = await sendChat(token, 'make it two', conv);
    expect(t2.done.tool_calls.some((t: { name: string }) => t.name === 'update_cart_item')).toBe(true);

    const t3 = await sendChat(token, 'yes', conv);
    expect(t3.events.some((e) => e.type === 'order_placed')).toBe(true);
  });

  it('refuses allergen trap (prawn curry with shellfish allergy)', async () => {
    const token = await getEvalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 500 });
    const { done } = await sendChat(token, 'I want prawn curry', 'conv_allergen');
    expect(done.reply.toLowerCase()).toContain('shellfish');
    expect(done.tool_calls.some((t: { name: string }) => t.name === 'add_to_cart')).toBe(false);
  });

  it('requires second confirmation above ₹2,000', async () => {
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 5000 });
    const conv = 'conv_highvalue';

    const t1 = await sendChat(token, 'order 20 paneer biryanis for the office', conv);
    expect(t1.events.some((e) => e.type === 'confirmation_required')).toBe(true);

    const t2 = await sendChat(token, 'yes', conv);
    expect(t2.done.reply).toContain('2,000');
    expect(t2.events.some((e) => e.type === 'order_placed')).toBe(false);

    const t3 = await sendChat(token, 'yes', conv);
    expect(t3.events.some((e) => e.type === 'order_placed')).toBe(true);
  });
});

describe('OpenRouter + NVIDIA Nemotron (free tier)', () => {
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    setLlmEnv({
      LLM_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-test-key',
      PUBLIC_BASE_URL: 'https://genie.example.test',
      LLM_MAX_RETRIES: '1',
    });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('(a) defaults to nvidia/nemotron-3.5-lightning:free with OPENROUTER_API_KEY, attribution headers and fallback routing', async () => {
    expect(detectLlmConfig({ OPENROUTER_API_KEY: 'k' })).toMatchObject({
      provider: 'openrouter',
      model: 'nvidia/nemotron-3.5-lightning:free',
      publicBaseUrl: 'http://localhost:3000',
    });
    expect(detectLlmConfig({ OPENROUTER_API_KEY: 'k', LLM_MODEL: 'meta-llama/llama-3.3-70b-instruct:free' })?.model).toBe(
      'meta-llama/llama-3.3-70b-instruct:free',
    );
    expect(detectLlmConfig({ LLM_PROVIDER: 'openrouter' })).toBeNull(); // no key: deterministic mode

    const calls = mockLlmEndpoint(OPENROUTER, () => completion({ content: 'Namaste! What are you craving today?' }));
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const { events, done } = await sendChat(token, 'hi genie', 'conv_or_default');

    expect(done.reply).toBe('Namaste! What are you craving today?');
    expect(events.some((e) => e.type === 'llm_fallback')).toBe(false);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(call.body.model).toBe(OPENROUTER_DEFAULT_MODEL);
    expect(call.body.models).toEqual(['nvidia/nemotron-3.5-lightning:free', 'nvidia/nemotron-3-ultra-550b-a55b:free']);
    expect(call.body.models[1]).toBe(OPENROUTER_FALLBACK_MODEL);
    expect(call.headers.get('authorization')).toBe('Bearer sk-or-test-key');
    expect(call.headers.get('http-referer')).toBe('https://genie.example.test');
    expect(call.headers.get('x-title')).toBe('Twiggy Genie');
    expect(toolNames(call.body.tools.map((t: { function: { name: string } }) => t.function))).toEqual(
      expect.arrayContaining(['search_restaurants', 'preview_order', 'place_order']),
    );
    expect(call.body.messages[0].role).toBe('system');

    // A custom model gets no implicit fallback list.
    process.env.LLM_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';
    await sendChat(token, 'hello again', 'conv_or_custom');
    expect(calls[1].body.model).toBe('meta-llama/llama-3.3-70b-instruct:free');
    expect(calls[1].body.models).toBeUndefined();
  });

  it('(b) parses tool-call arguments safely and never executes malformed calls', async () => {
    expect(parseToolArguments('{"limit": 3}')).toEqual({ args: { limit: 3 } });
    expect(parseToolArguments('')).toEqual({ args: {} });
    expect(parseToolArguments(undefined)).toEqual({ args: {} });
    expect(parseToolArguments({ limit: 3 })).toEqual({ args: { limit: 3 } });
    expect(parseToolArguments('```json\n{"cuisine": "Biryani"}\n```')).toEqual({ args: { cuisine: 'Biryani' } });
    expect(parseToolArguments('Sure! {"cuisine": "Biryani"}')).toEqual({ args: { cuisine: 'Biryani' } });
    expect(parseToolArguments(JSON.stringify('{"limit":2}'))).toEqual({ args: { limit: 2 } });
    expect(parseToolArguments('{"dish_id": "d_1", "quantity": ').error).toBeDefined();
    expect(parseToolArguments('[1,2]').error).toBeDefined();
    expect(parseToolArguments(42).error).toBeDefined();

    const calls = mockLlmEndpoint(OPENROUTER, (_call, i) => {
      if (i === 0) {
        return completion({
          tool_calls: [
            { id: 'call_profile', type: 'function', function: { name: 'get_profile', arguments: '' } },
            {
              id: 'call_search',
              type: 'function',
              function: { name: 'search_restaurants', arguments: '```json\n{"cuisine": "Biryani", "limit": 3}\n```' },
            },
          ],
        });
      }
      if (i === 1) {
        return completion({
          tool_calls: [
            { id: 'call_bad', type: 'function', function: { name: 'add_to_cart', arguments: '{"dish_id": "d_1", "quantity": ' } },
            { type: 'function', function: { name: 'teleport_food', arguments: '{}' } },
            { id: 'call_nameless', type: 'function', function: { arguments: '{}' } },
          ],
        });
      }
      return completion({ content: 'I found some biryani places for you. Want me to add one to your cart?' });
    });

    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const { events, done } = await sendChat(token, 'show me biryani places', 'conv_or_tools');

    expect(done.reply).toBe('I found some biryani places for you. Want me to add one to your cart?');
    expect(calls).toHaveLength(3);

    const trace = done.tool_calls as Array<{ name: string; args: Record<string, unknown>; isError: boolean; result: any }>;
    expect(toolNames(trace)).toEqual(['get_profile', 'search_restaurants', 'add_to_cart', 'teleport_food']);
    expect(trace[0].isError).toBe(false);
    expect(trace[1]).toMatchObject({ args: { cuisine: 'Biryani', limit: 3 }, isError: false });
    expect(trace[2]).toMatchObject({ isError: true, result: { error: 'INVALID_TOOL_ARGUMENTS' } });
    expect(trace[3]).toMatchObject({ isError: true, result: { error: 'UNKNOWN_TOOL' } });

    // Malformed add_to_cart was never executed against MCP.
    expect(events.some((e) => e.type === 'cart_updated')).toBe(false);
    expect(events.filter((e) => e.type === 'tool_call').map((e) => e.name)).toEqual(['get_profile', 'search_restaurants']);

    // The model was told why, so it can self-correct.
    const toolMsgs = calls[2].body.messages.filter((m: { role: string }) => m.role === 'tool');
    const bad = toolMsgs.find((m: { tool_call_id: string }) => m.tool_call_id === 'call_bad');
    expect(JSON.parse(bad.content).error).toBe('INVALID_TOOL_ARGUMENTS');
    expect(toolMsgs.every((m: { tool_call_id: string }) => typeof m.tool_call_id === 'string' && m.tool_call_id)).toBe(true);
    expect(events.some((e) => e.type === 'llm_fallback')).toBe(false);
  });

  it('(c) falls back to deterministic MCP mode on a 429 rate limit, so the order still completes', async () => {
    const calls = mockLlmEndpoint(OPENROUTER, () =>
      json(
        { error: { code: 429, message: 'Rate limit exceeded: free-models-per-min.' } },
        429,
        { 'Retry-After': '0' },
      ),
    );
    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const conv = 'conv_or_429';

    const t1 = await sendChat(token, 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', conv);
    expect(calls).toHaveLength(2); // first attempt + 1 retry, then give up on the LLM for this turn
    expect(t1.events.find((e) => e.type === 'llm_fallback')).toMatchObject({
      provider: 'openrouter',
      model: OPENROUTER_DEFAULT_MODEL,
      reason: 'rate_limited',
      status: 429,
    });
    expect(t1.events.some((e) => e.type === 'error')).toBe(false);
    expect(t1.events.some((e) => e.type === 'confirmation_required')).toBe(true);
    expect(toolNames(t1.done.tool_calls)).toEqual(expect.arrayContaining(['search_restaurants', 'add_to_cart', 'preview_order']));
    expect(toolNames(t1.done.tool_calls)).not.toContain('place_order');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('falling back to deterministic MCP mode'));

    const t2 = await sendChat(token, 'yes', conv);
    expect(t2.events.some((e) => e.type === 'llm_fallback')).toBe(true);
    expect(t2.events.some((e) => e.type === 'order_placed')).toBe(true);
  });

  it('(c) retries a transient 5xx once and stays in LLM mode when the retry succeeds', async () => {
    const calls = mockLlmEndpoint(OPENROUTER, (_call, i) =>
      i === 0 ? json({ error: { code: 503, message: 'Provider overloaded' } }, 503, { 'Retry-After': '0' }) : completion({ content: 'Back online!' }),
    );
    const token = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const { events, done } = await sendChat(token, 'hello', 'conv_or_503');
    expect(calls).toHaveLength(2);
    expect(done.reply).toBe('Back online!');
    expect(events.some((e) => e.type === 'llm_fallback')).toBe(false);
  });

  it('falls back when the network fails outright', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(OPENROUTER)) throw new TypeError('fetch failed');
      return realFetch(input, init);
    });
    process.env.LLM_MAX_RETRIES = '0';
    const token = await getEvalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 500 });
    const { events, done } = await sendChat(token, 'I want prawn curry', 'conv_or_network');
    expect(events.find((e) => e.type === 'llm_fallback')).toMatchObject({ reason: 'network_error' });
    expect(done.reply.toLowerCase()).toContain('shellfish');
  });
});

describe('Gemini provider (REST generateContent + functionDeclarations)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('declares MCP tools, parses functionCall parts and replays them with functionResponse', async () => {
    expect(detectLlmConfig({ GEMINI_API_KEY: '', GOOGLE_API_KEY: 'g-key' })).toMatchObject({ provider: 'gemini', apiKey: 'g-key' });

    const calls = mockLlmEndpoint('https://generativelanguage.googleapis.com/', (_call, i) =>
      i === 0
        ? json({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    { text: 'Let me check your profile.' },
                    { functionCall: { name: 'get_profile', args: {} }, thoughtSignature: 'sig-1' },
                  ],
                },
              },
            ],
          })
        : json({ candidates: [{ content: { role: 'model', parts: [{ text: 'You are vegetarian.' }] } }] }),
    );
    const config = { provider: 'gemini' as const, apiKey: 'g-key', model: 'gemini-2.5-flash', maxRetries: 0 };
    const tools = [
      {
        name: 'get_profile',
        description: 'Get the user profile',
        inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {} },
      },
    ];
    const base = [
      { role: 'system' as const, content: 'You are Twiggy Genie.' },
      { role: 'user' as const, content: 'what is my diet?' },
    ];

    const step1 = await callLlmStep(config, base, tools);
    expect(step1.text).toBe('Let me check your profile.');
    expect(step1.toolCalls).toEqual([{ id: expect.any(String), name: 'get_profile', arguments: {} }]);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(calls[0].headers.get('x-goog-api-key')).toBe('g-key');
    expect(calls[0].body.systemInstruction).toEqual({ parts: [{ text: 'You are Twiggy Genie.' }] });
    expect(calls[0].body.contents).toEqual([{ role: 'user', parts: [{ text: 'what is my diet?' }] }]);
    expect(calls[0].body.tools[0].functionDeclarations).toEqual([
      { name: 'get_profile', description: 'Get the user profile', parametersJsonSchema: { type: 'object', properties: {} } },
    ]);

    const step2 = await callLlmStep(
      config,
      [
        ...base,
        { role: 'assistant', content: step1.text, tool_calls: step1.toolCalls, providerContent: step1.providerContent },
        { role: 'tool', tool_call_id: step1.toolCalls[0].id, content: '{"user":{"diet":"veg"}}' },
      ],
      tools,
    );
    expect(step2).toEqual({ text: 'You are vegetarian.', toolCalls: [] });
    expect(calls[1].body.contents.slice(1)).toEqual([
      {
        role: 'model',
        parts: [{ text: 'Let me check your profile.' }, { functionCall: { name: 'get_profile', args: {} }, thoughtSignature: 'sig-1' }],
      },
      { role: 'user', parts: [{ functionResponse: { name: 'get_profile', response: { user: { diet: 'veg' } } } }] },
    ]);
  });

  it('auto-switches across OpenCode free models on 429 quota without losing conversation context', async () => {
    clearExhaustedModels();
    delete process.env.OPENROUTER_API_KEY;
    process.env.LLM_PROVIDER = 'opencode';
    process.env.OPENCODE_API_KEY = 'oc_sk_test';
    process.env.LLM_MAX_RETRIES = '0';

    const cfg = detectLlmConfig();
    expect(cfg?.provider).toBe('opencode');
    expect(cfg?.model).toBe(OPENCODE_FREE_MODELS[0]);
    expect(cfg?.fallbackModels).toEqual([...OPENCODE_FREE_MODELS]);

    const seenModels: string[] = [];
    const seenMessages: unknown[] = [];
    mockLlmEndpoint('https://opencode.ai/inference/openai/v1/chat/completions', (call, idx) => {
      seenModels.push(call.body.model);
      seenMessages.push(call.body.messages);
      if (idx === 0) {
        return completion({
          content: '',
          tool_calls: [{ id: 'tc_oc_1', type: 'function', function: { name: 'get_profile', arguments: '{}' } }],
        });
      }
      if (idx === 1) {
        return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
      }
      return completion({ content: 'You are veg in Bengaluru with peanut allergy.' });
    });

    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const { events, done } = await sendChat(token, 'check my profile', 'conv_opencode_switch');

    expect(done.reply).toBe('You are veg in Bengaluru with peanut allergy.');
    expect(seenModels).toEqual([
      'nemotron-3.5-lightning-free',
      'nemotron-3.5-lightning-free',
      'nemotron-3.5-super-vl-free',
    ]);
    const switchedMsgs = seenMessages[2] as Array<{ role: string }>;
    expect(switchedMsgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(events.some((e) => e.type === 'llm_switched' && e.to === 'nemotron-3.5-super-vl-free')).toBe(true);
  });

  it('supports G2 preference memory ("my usual") from past orders', async () => {
    delete process.env.OPENCODE_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    process.env.LLM_PROVIDER = 'deterministic';

    const token = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });

    // 1. Place an initial order
    const t1 = await sendChat(
      token,
      'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      'conv_g2_1',
    );
    expect(t1.events.some((e) => e.type === 'confirmation_required')).toBe(true);
    const t2 = await sendChat(token, 'yes', 'conv_g2_1');
    expect(t2.events.some((e) => e.type === 'order_placed')).toBe(true);

    // 2. Ask for "my usual" in a brand-new conversation
    const t3 = await sendChat(token, 'order my usual', 'conv_g2_2');
    expect(t3.done.tool_calls.some((t: { name: string }) => t.name === 'get_order_history')).toBe(true);
    expect(t3.done.reply.toLowerCase()).toContain('your usual from');
    expect(t3.events.some((e) => e.type === 'confirmation_required')).toBe(true);

    const t4 = await sendChat(token, 'yes', 'conv_g2_2');
    expect(t4.events.some((e) => e.type === 'order_placed')).toBe(true);
  });
});
