import { randomUUID } from 'node:crypto';
import type { McpToolDef } from './mcpBridge.js';

export type LlmProvider = 'opencode' | 'anthropic' | 'openai' | 'openrouter' | 'groq' | 'gemini';

/** Ordered pool of OpenCode free models; auto-switched on quota/rate-limit without losing context. */
export const OPENCODE_FREE_MODELS = [
  'nemotron-3.5-lightning-free',
  'nemotron-3.5-super-vl-free',
  'deepseek-v4.1-flash-free',
  'mimo-v2.6-flash-free',
  'muse-ember-1.1-free',
  'hy4-flash-free',
  'flint-v1.1-free',
  'iceman-free',
  'big-pickle',
] as const;

export const OPENCODE_DEFAULT_BASE_URL = 'https://opencode.ai/inference/openai/v1';

/** Default OpenRouter model: NVIDIA Nemotron on the free tier. Override with LLM_MODEL. */
export const OPENROUTER_DEFAULT_MODEL = 'nvidia/nemotron-3.5-lightning:free';
/** Model OpenRouter routes to when the default free model is rate-limited or unavailable. */
export const OPENROUTER_FALLBACK_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';
export const APP_TITLE = 'Twiggy Genie';
const DEFAULT_PUBLIC_BASE_URL = 'http://localhost:3000';

const BASE_BACKOFF_MS = 400;
const MAX_BACKOFF_MS = 2_000;

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Set when the model's raw arguments were unusable. Such calls are answered with an error, never executed. */
  invalidArguments?: string;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: LlmToolCall[];
  /** Provider-native assistant content to replay verbatim on the next step (Gemini parts carry thought signatures). */
  providerContent?: unknown;
}

export interface LlmStepResult {
  text: string;
  toolCalls: LlmToolCall[];
  providerContent?: unknown;
}

export interface LlmConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  /** Optional custom OpenAI-compatible base URL (e.g. OpenCode inference). */
  baseUrl?: string;
  /** Ordered fallback models to auto-switch to on 429/quota/5xx without losing context. */
  fallbackModels?: string[];
  /** Sent to OpenRouter as HTTP-Referer for app attribution. */
  publicBaseUrl?: string;
  /** Retries per step for 429/5xx/network failures (default 1). */
  maxRetries?: number;
  /** Per-request timeout in ms (default 30 000). */
  timeoutMs?: number;
}

/** Any failure talking to the model provider. `status` 0 means network error or timeout. */
export class LlmApiError extends Error {
  constructor(
    readonly provider: LlmProvider,
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'LlmApiError';
  }

  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

const PROVIDER_LABEL: Record<LlmProvider, string> = {
  opencode: 'OpenCode',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  gemini: 'Gemini',
};

const MODEL_COOLDOWN_MS = 5 * 60_000;
const exhaustedModels = new Map<string, number>();

export function markModelExhausted(model: string, cooldownMs = MODEL_COOLDOWN_MS): void {
  exhaustedModels.set(model, Date.now() + cooldownMs);
}

export function clearExhaustedModels(): void {
  exhaustedModels.clear();
}

export function isModelExhausted(model: string): boolean {
  const until = exhaustedModels.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    exhaustedModels.delete(model);
    return false;
  }
  return true;
}

export function getCandidateModels(config: LlmConfig): string[] {
  const all = [config.model, ...(config.fallbackModels ?? [])].filter((m, i, a) => Boolean(m) && a.indexOf(m) === i);
  const healthy = all.filter((m) => !isModelExhausted(m));
  return healthy.length > 0 ? healthy : all;
}

function intEnv(raw: string | undefined, def: number, min: number, max: number): number {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isInteger(n) && n >= min && n <= max ? n : def;
}

export function detectLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const forced = env.LLM_PROVIDER?.trim().toLowerCase();
  if (forced === 'deterministic') return null;

  const wants = (p: LlmProvider) => !forced || forced === p;
  const fallbackFromEnv = env.LLM_FALLBACK_MODELS?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const make = (
    provider: LlmProvider,
    apiKey: string,
    defaultModel: string,
    extra: Partial<LlmConfig> = {},
  ): LlmConfig => ({
    provider,
    apiKey,
    model: env.LLM_MODEL?.trim() || defaultModel,
    ...(fallbackFromEnv?.length ? { fallbackModels: fallbackFromEnv } : {}),
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim() || DEFAULT_PUBLIC_BASE_URL,
    maxRetries: intEnv(env.LLM_MAX_RETRIES, 1, 0, 5),
    timeoutMs: intEnv(env.LLM_TIMEOUT_MS, 30_000, 1_000, 120_000),
    ...extra,
  });

  const opencodeKey = env.OPENCODE_API_KEY?.trim();
  if (wants('opencode') && opencodeKey) {
    return make('opencode', opencodeKey, OPENCODE_FREE_MODELS[0], {
      baseUrl: (env.OPENCODE_BASE_URL?.trim() || OPENCODE_DEFAULT_BASE_URL).replace(/\/$/, ''),
      fallbackModels: fallbackFromEnv?.length ? fallbackFromEnv : [...OPENCODE_FREE_MODELS],
    });
  }
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  if (wants('anthropic') && anthropicKey) return make('anthropic', anthropicKey, 'claude-3-5-sonnet-latest');
  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (wants('openai') && openaiKey) return make('openai', openaiKey, 'gpt-4o-mini');
  const openrouterKey = env.OPENROUTER_API_KEY?.trim();
  if (wants('openrouter') && openrouterKey) return make('openrouter', openrouterKey, OPENROUTER_DEFAULT_MODEL);
  const groqKey = env.GROQ_API_KEY?.trim();
  if (wants('groq') && groqKey) return make('groq', groqKey, 'llama-3.3-70b-versatile');
  const geminiKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
  if (wants('gemini') && geminiKey) return make('gemini', geminiKey, 'gemini-2.5-flash');
  return null;
}

// ---------------------------------------------------------------------------
// Tool-call argument parsing (models, especially small free ones, emit sloppy JSON)
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parses a model's tool-call arguments into an object. Accepts objects, JSON strings, JSON wrapped in
 * markdown fences or prose, and double-encoded JSON. Anything else yields `{ args: {}, error }`.
 */
export function parseToolArguments(raw: unknown): { args: Record<string, unknown>; error?: string } {
  if (raw === undefined || raw === null) return { args: {} };
  if (isPlainObject(raw)) return { args: raw };
  if (typeof raw !== 'string') return { args: {}, error: `arguments must be a JSON object, got ${Array.isArray(raw) ? 'array' : typeof raw}` };

  const text = raw.trim();
  if (!text) return { args: {} };

  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) candidates.push(fenced[1].trim());
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));

  for (const candidate of candidates) {
    try {
      let value: unknown = JSON.parse(candidate);
      if (typeof value === 'string') value = JSON.parse(value); // double-encoded
      if (value === null) return { args: {} };
      if (isPlainObject(value)) return { args: value };
    } catch {
      // try the next candidate
    }
  }
  return { args: {}, error: 'arguments are not a valid JSON object' };
}

function makeToolCall(id: unknown, name: string, rawArgs: unknown, idPrefix: string): LlmToolCall {
  const { args, error } = parseToolArguments(rawArgs);
  return {
    id: typeof id === 'string' && id.trim() ? id : `${idPrefix}_${randomUUID().slice(0, 8)}`,
    name,
    arguments: args,
    ...(error ? { invalidArguments: error } : {}),
  };
}

// ---------------------------------------------------------------------------
// HTTP with timeout + bounded retries for 429 / 5xx / network errors
// ---------------------------------------------------------------------------

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function summarizeErrorBody(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
    const msg = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message);
    if (typeof msg === 'string' && msg) return msg.slice(0, 300);
  } catch {
    // not JSON
  }
  return raw.slice(0, 300) || '(empty body)';
}

function toLlmError(provider: LlmProvider, err: unknown, timeoutMs: number): LlmApiError {
  if (err instanceof LlmApiError) return err;
  const label = PROVIDER_LABEL[provider];
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return new LlmApiError(provider, 0, `${label} request timed out after ${timeoutMs}ms`);
  }
  return new LlmApiError(provider, 0, `${label} request failed: ${err instanceof Error ? err.message : String(err)}`);
}

async function postOnce(config: LlmConfig, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const label = PROVIDER_LABEL[config.provider];
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs ?? 30_000),
  });
  const raw = await res.text();
  if (!res.ok) {
    throw new LlmApiError(
      config.provider,
      res.status,
      `${label} API error ${res.status}: ${summarizeErrorBody(raw)}`,
      parseRetryAfter(res.headers.get('retry-after')),
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new LlmApiError(config.provider, 502, `${label} returned a non-JSON response`);
  }
  // OpenRouter can report upstream failures inside a 200 body.
  const apiError = (data as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (apiError) {
    const code = Number(apiError.code);
    const status = Number.isInteger(code) && code >= 400 && code < 600 ? code : 502;
    throw new LlmApiError(config.provider, status, `${label} API error ${status}: ${String(apiError.message ?? 'unknown error')}`);
  }
  return data;
}

async function postJson(config: LlmConfig, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const maxRetries = config.maxRetries ?? 1;
  for (let attempt = 0; ; attempt++) {
    try {
      return await postOnce(config, url, headers, body);
    } catch (err) {
      const e = toLlmError(config.provider, err, config.timeoutMs ?? 30_000);
      if (!e.retryable || attempt >= maxRetries) throw e;
      const delay = Math.min(e.retryAfterMs ?? BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export async function callLlmStep(config: LlmConfig, messages: LlmMessage[], tools: McpToolDef[]): Promise<LlmStepResult> {
  if (config.provider === 'anthropic') return callAnthropic(config, messages, tools);
  if (config.provider === 'gemini') return callGemini(config, messages, tools);
  return callOpenAiCompatible(config, messages, tools);
}

async function callAnthropic(config: LlmConfig, messages: LlmMessage[], tools: McpToolDef[]): Promise<LlmStepResult> {
  const sys = messages.find((m) => m.role === 'system')?.content ?? '';
  const body = {
    model: config.model,
    max_tokens: 1024,
    system: sys,
    ...(tools.length
      ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) }
      : {}),
    messages: messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') {
          return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }] };
        }
        if (m.role === 'assistant' && m.tool_calls?.length) {
          return {
            role: 'assistant',
            content: [
              ...(m.content ? [{ type: 'text', text: m.content }] : []),
              ...m.tool_calls.map((tc) => ({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments })),
            ],
          };
        }
        return { role: m.role, content: m.content };
      }),
  };

  const data = (await postJson(
    config,
    'https://api.anthropic.com/v1/messages',
    { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
    body,
  )) as { content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }> };
  const content = Array.isArray(data.content) ? data.content : [];
  const text = content
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n');
  const toolCalls = content
    .filter((c) => c.type === 'tool_use' && typeof c.name === 'string' && c.name)
    .map((c) => makeToolCall(c.id, c.name!, c.input, 'toolu'));
  return { text, toolCalls };
}

const OPENAI_COMPATIBLE_ENDPOINTS: Record<'opencode' | 'openai' | 'openrouter' | 'groq', string> = {
  opencode: `${OPENCODE_DEFAULT_BASE_URL}/chat/completions`,
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
      tool_calls?: Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>;
    };
  }>;
}

async function callOpenAiCompatible(config: LlmConfig, messages: LlmMessage[], tools: McpToolDef[]): Promise<LlmStepResult> {
  const provider = config.provider as keyof typeof OPENAI_COMPATIBLE_ENDPOINTS;
  const body: Record<string, unknown> = {
    model: config.model,
    ...(tools.length
      ? {
          tools: tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.inputSchema },
          })),
        }
      : {}),
    messages: messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    }),
  };

  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = config.publicBaseUrl || DEFAULT_PUBLIC_BASE_URL;
    headers['X-Title'] = APP_TITLE;
    // Free models are rate-limited aggressively; let OpenRouter fail over to the larger Nemotron.
    if (config.model === OPENROUTER_DEFAULT_MODEL) body.models = [config.model, OPENROUTER_FALLBACK_MODEL];
  }

  const endpoint =
    provider === 'opencode' && config.baseUrl
      ? `${config.baseUrl.replace(/\/$/, '')}/chat/completions`
      : OPENAI_COMPATIBLE_ENDPOINTS[provider];

  const data = (await postJson(config, endpoint, headers, body)) as OpenAiChatResponse;
  const msg = data.choices?.[0]?.message;
  if (!msg) throw new LlmApiError(config.provider, 502, `${PROVIDER_LABEL[config.provider]} returned no choices`);

  const rawText = Array.isArray(msg.content)
    ? msg.content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
    : (msg.content ?? '');
  const text = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const toolCalls: LlmToolCall[] = [];
  for (const tc of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const name = typeof tc?.function?.name === 'string' ? tc.function.name.trim() : '';
    if (name) toolCalls.push(makeToolCall(tc.id, name, tc.function?.arguments, 'call'));
  }
  return { text, toolCalls };
}

// ---- Gemini (REST generateContent + functionDeclarations) -------------------

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name?: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  [key: string]: unknown;
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

/** Prefix for ids we mint when Gemini omits functionCall.id; those are never echoed back to the API. */
const GEMINI_LOCAL_ID_PREFIX = 'gemini_call';

function toFunctionResponse(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    return isPlainObject(parsed) ? parsed : { result: parsed };
  } catch {
    return { result: content };
  }
}

function toGeminiContents(messages: LlmMessage[]): GeminiContent[] {
  const toolNames = new Map<string, string>();
  const contents: GeminiContent[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;

    if (m.role === 'assistant') {
      for (const tc of m.tool_calls ?? []) toolNames.set(tc.id, tc.name);
      const parts: GeminiPart[] = Array.isArray(m.providerContent)
        ? (m.providerContent as GeminiPart[])
        : [
            ...(m.content ? [{ text: m.content }] : []),
            ...(m.tool_calls ?? []).map((tc) => ({
              functionCall: {
                name: tc.name,
                args: tc.arguments,
                ...(tc.id.startsWith(GEMINI_LOCAL_ID_PREFIX) ? {} : { id: tc.id }),
              },
            })),
          ];
      if (parts.length) contents.push({ role: 'model', parts });
      continue;
    }

    if (m.role === 'tool') {
      const id = m.tool_call_id ?? '';
      const part: GeminiPart = {
        functionResponse: {
          ...(id && !id.startsWith(GEMINI_LOCAL_ID_PREFIX) ? { id } : {}),
          name: toolNames.get(id) ?? 'unknown_tool',
          response: toFunctionResponse(m.content),
        },
      };
      // All responses to one model turn go back together in a single user turn.
      const last = contents.at(-1);
      if (last?.role === 'user' && last.parts.every((p) => p.functionResponse)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }

    contents.push({ role: 'user', parts: [{ text: m.content }] });
  }
  return contents;
}

async function callGemini(config: LlmConfig, messages: LlmMessage[], tools: McpToolDef[]): Promise<LlmStepResult> {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const body = {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: toGeminiContents(messages),
    ...(tools.length
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description || t.name,
                parametersJsonSchema: Object.fromEntries(Object.entries(t.inputSchema).filter(([k]) => k !== '$schema')),
              })),
            },
          ],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        }
      : {}),
  };

  const model = config.model.replace(/^models\//, '');
  const data = (await postJson(
    config,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': config.apiKey },
    body,
  )) as { candidates?: Array<{ content?: { parts?: GeminiPart[] } }>; promptFeedback?: { blockReason?: string } };

  const candidate = data.candidates?.[0];
  if (!candidate) {
    const blocked = data.promptFeedback?.blockReason;
    throw new LlmApiError('gemini', blocked ? 400 : 502, blocked ? `Gemini blocked the prompt (${blocked})` : 'Gemini returned no candidates');
  }

  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
  const toolCalls = parts
    .filter((p) => typeof p.functionCall?.name === 'string' && p.functionCall.name)
    .map((p) => makeToolCall(p.functionCall!.id, p.functionCall!.name!, p.functionCall!.args, GEMINI_LOCAL_ID_PREFIX));
  // Replay the model's own parts next step so thought signatures survive the tool round-trip.
  return { text, toolCalls, ...(toolCalls.length ? { providerContent: parts } : {}) };
}
