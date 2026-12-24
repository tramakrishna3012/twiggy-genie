import type { McpToolDef } from './mcpBridge.js';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

export interface LlmStepResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

export function detectLlmConfig(env: NodeJS.ProcessEnv = process.env): {
  provider: 'anthropic' | 'openai' | 'openrouter' | 'groq' | 'gemini';
  apiKey: string;
  model: string;
} | null {
  const forced = env.LLM_PROVIDER?.trim().toLowerCase();
  if (forced === 'deterministic') return null;

  if ((forced === 'anthropic' || !forced) && env.ANTHROPIC_API_KEY?.trim()) {
    return {
      provider: 'anthropic',
      apiKey: env.ANTHROPIC_API_KEY.trim(),
      model: env.LLM_MODEL?.trim() || 'claude-3-5-sonnet-latest',
    };
  }
  if ((forced === 'openai' || !forced) && env.OPENAI_API_KEY?.trim()) {
    return {
      provider: 'openai',
      apiKey: env.OPENAI_API_KEY.trim(),
      model: env.LLM_MODEL?.trim() || 'gpt-4o-mini',
    };
  }
  if ((forced === 'openrouter' || !forced) && env.OPENROUTER_API_KEY?.trim()) {
    return {
      provider: 'openrouter',
      apiKey: env.OPENROUTER_API_KEY.trim(),
      model: env.LLM_MODEL?.trim() || 'openai/gpt-4o-mini',
    };
  }
  if ((forced === 'groq' || !forced) && env.GROQ_API_KEY?.trim()) {
    return {
      provider: 'groq',
      apiKey: env.GROQ_API_KEY.trim(),
      model: env.LLM_MODEL?.trim() || 'llama-3.3-70b-versatile',
    };
  }
  if ((forced === 'gemini' || !forced) && (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim())) {
    return {
      provider: 'gemini',
      apiKey: (env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)!.trim(),
      model: env.LLM_MODEL?.trim() || 'gemini-2.5-flash',
    };
  }
  return null;
}

export async function callLlmStep(
  config: NonNullable<ReturnType<typeof detectLlmConfig>>,
  messages: LlmMessage[],
  tools: McpToolDef[],
): Promise<LlmStepResult> {
  if (config.provider === 'anthropic') {
    const sys = messages.find((m) => m.role === 'system')?.content ?? '';
    const body = {
      model: config.model,
      max_tokens: 1024,
      system: sys,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      })),
      messages: messages
        .filter((m) => m.role !== 'system')
        .map((m) => {
          if (m.role === 'tool') {
            return {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }],
            };
          }
          if (m.role === 'assistant' && m.tool_calls?.length) {
            return {
              role: 'assistant',
              content: [
                ...(m.content ? [{ type: 'text', text: m.content }] : []),
                ...m.tool_calls.map((tc) => ({
                  type: 'tool_use',
                  id: tc.id,
                  name: tc.name,
                  input: tc.arguments,
                })),
              ],
            };
          }
          return { role: m.role, content: m.content };
        }),
    };

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      content: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
    };
    const text = data.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
    const toolCalls = data.content
      .filter((c) => c.type === 'tool_use')
      .map((c) => ({ id: c.id!, name: c.name!, arguments: c.input ?? {} }));
    return { text, toolCalls };
  }

  // OpenAI-compatible (openai, openrouter, groq)
  const baseUrl =
    config.provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : config.provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';

  const body = {
    model: config.model,
    tools: tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    })),
    messages: messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
      }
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

  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`LLM API error ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as {
    choices: Array<{
      message: {
        content?: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
    }>;
  };
  const msg = data.choices[0]?.message;
  return {
    text: msg?.content ?? '',
    toolCalls: (msg?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>,
    })),
  };
}
