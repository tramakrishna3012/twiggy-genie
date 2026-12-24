/**
 * Thin HTTP client from the MCP Server to the Twiggy Commerce API.
 * Always forwards the caller's Bearer token so every operation is strictly user-scoped.
 */

export interface CommerceErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

export class CommerceApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CommerceApiError';
  }
}

export class CommerceClient {
  constructor(private readonly baseUrl: string) {}

  async request<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T> {
    const url = new URL(path, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
      }
    }

    const res = await fetch(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }

    if (!res.ok) {
      const errObj = (parsed as CommerceErrorBody | null)?.error;
      throw new CommerceApiError(
        res.status,
        errObj?.code ?? `HTTP_${res.status}`,
        errObj?.message ?? `Commerce API error (${res.status})`,
        errObj?.details,
      );
    }

    return parsed as T;
  }
}
