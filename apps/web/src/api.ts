import type { CartView, HealthInfo, OrderView, UserProfile } from './types';

async function apiFetch<T>(path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchHealth(): Promise<HealthInfo> {
  return apiFetch('/health', null, { headers: { Accept: 'application/json' } });
}

/** Auth responses: login/signup return `user`; `/api/eval/token` returns only `{ token }` (or `{ token, profile }`). */
export interface AuthResponse {
  token: string;
  user?: UserProfile;
  profile?: UserProfile;
}

export function createEvalToken(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
}): Promise<AuthResponse> {
  return apiFetch('/api/eval/token', null, { method: 'POST', body: JSON.stringify(profile) });
}

export function loginUser(email: string, password: string): Promise<AuthResponse> {
  return apiFetch('/api/auth/login', null, { method: 'POST', body: JSON.stringify({ email, password }) });
}

export function signupUser(body: {
  email: string;
  password: string;
  display_name: string;
  city: string;
  diet: 'veg' | 'jain' | 'egg' | 'nonveg';
  allergens: string[];
}): Promise<AuthResponse> {
  return apiFetch('/api/auth/signup', null, { method: 'POST', body: JSON.stringify(body) });
}

export function fetchProfile(token: string): Promise<{ user: UserProfile }> {
  return apiFetch('/api/me', token);
}

export function fetchCart(token: string): Promise<{ cart: CartView }> {
  return apiFetch('/api/cart', token);
}

export function updateCartQty(token: string, dishId: string, quantity: number): Promise<{ cart: CartView }> {
  return apiFetch(`/api/cart/items/${encodeURIComponent(dishId)}`, token, {
    method: 'PATCH',
    body: JSON.stringify({ quantity }),
  });
}

export function clearCartApi(token: string): Promise<{ cart: CartView }> {
  return apiFetch('/api/cart', token, { method: 'DELETE' });
}

export function fetchOrders(token: string): Promise<{ orders: OrderView[] }> {
  return apiFetch('/api/orders', token);
}

export function cancelOrderApi(token: string, orderId: string): Promise<{ order: OrderView }> {
  return apiFetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, token, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Cancelled by user' }),
  });
}

export async function streamChat(
  token: string,
  message: string,
  conversationId: string,
  onEvent: (ev: Record<string, unknown>) => void,
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message, conversation_id: conversationId }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Chat failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n\n');
    buffer = lines.pop() ?? '';
    for (const chunk of lines) {
      if (chunk.startsWith('data: ')) {
        try {
          onEvent(JSON.parse(chunk.slice(6)) as Record<string, unknown>);
        } catch {
          // ignore malformed chunk
        }
      }
    }
  }
}
