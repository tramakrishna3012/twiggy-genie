import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export class McpSessionBridge {
  private client: Client | null = null;

  constructor(
    private readonly mcpUrl: string,
    private readonly token: string,
  ) {}

  async connect(): Promise<void> {
    if (this.client) return;
    const client = new Client({ name: 'twiggy-genie-bff', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${this.token}` },
      },
    });
    await client.connect(transport);
    this.client = client;
  }

  async listTools(): Promise<McpToolDef[]> {
    await this.connect();
    const { tools } = await this.client!.listTools();
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolTraceEntry> {
    await this.connect();
    const id = `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const t0 = Date.now();
    const res = await this.client!.callTool({ name, arguments: args });
    const durationMs = Date.now() - t0;

    const first = (res.content as Array<{ type: string; text?: string }> | undefined)?.[0];
    let parsed: unknown = first?.text ?? null;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        // leave as string
      }
    }

    return {
      id,
      name,
      args,
      result: parsed,
      isError: Boolean(res.isError),
      durationMs,
    };
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
    }
  }
}
