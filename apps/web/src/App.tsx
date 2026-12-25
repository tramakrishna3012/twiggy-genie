import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  Plus,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  Terminal,
  User,
  XCircle,
} from 'lucide-react';
import {
  cancelOrderApi,
  clearCartApi,
  createEvalToken,
  fetchCart,
  fetchOrders,
  fetchProfile,
  loginUser,
  signupUser,
  streamChat,
  updateCartQty,
} from './api';
import type { CartView, ChatMessage, ConfirmationView, OrderView, ToolTraceEntry, UserProfile } from './types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
const ALLERGENS = ['peanut', 'dairy', 'gluten', 'shellfish', 'soy', 'egg', 'tree_nut'] as const;
const ORDER_STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

const QUICK_PROMPTS = [
  'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
  'get me a light jain lunch',
  'make it two',
  'swap for something less spicy',
];

interface HealthInfo {
  genie_mode: string;
  llm?: { provider: string; model: string } | null;
  restaurants?: number;
  dishes?: number;
}

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toFixed(0)}`;
}

function MotionBackground() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05070d]">
      <div className="aurora-orb-1 absolute -left-32 -top-32 h-[540px] w-[540px] rounded-full bg-amber-500/20 blur-[130px]" />
      <div className="aurora-orb-2 absolute -bottom-40 -right-24 h-[620px] w-[620px] rounded-full bg-emerald-500/15 blur-[150px]" />
      <div className="aurora-orb-3 absolute left-1/3 top-1/3 h-[440px] w-[440px] rounded-full bg-indigo-500/15 blur-[140px]" />
      <div className="bg-mesh-grid absolute inset-0 opacity-40" />
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#05070d]/30 to-[#05070d]/85" />
    </div>
  );
}

function ToolTraceList({ calls }: { calls: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!calls.length) return null;

  return (
    <div className="mt-2.5 overflow-hidden rounded-xl border border-white/10 bg-black/35 text-xs backdrop-blur-md">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-slate-300 transition hover:bg-white/5 hover:text-white"
      >
        <span className="flex items-center gap-1.5 font-medium">
          <Terminal className="h-3.5 w-3.5 text-amber-400" />
          MCP Tool Trace ({calls.length})
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="space-y-2 border-t border-white/10 p-2.5">
          {calls.map((tc) => (
            <div key={tc.id} className="rounded-lg border border-white/5 bg-black/50 p-2.5 font-mono text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className={tc.isError ? 'text-rose-400' : 'text-emerald-400'}>
                  {tc.name}({JSON.stringify(tc.args)})
                </span>
                <span className="shrink-0 text-slate-500">{tc.durationMs}ms</span>
              </div>
              <pre className="mt-1.5 max-h-32 overflow-auto text-slate-400">
                {JSON.stringify(tc.result, null, 2)}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ConfirmationCard({
  conf,
  onConfirm,
  disabled,
}: {
  conf: ConfirmationView;
  onConfirm: () => void;
  disabled: boolean;
}) {
  return (
    <div className="mt-3 rounded-2xl border border-amber-400/30 bg-gradient-to-br from-amber-500/15 via-amber-950/25 to-black/40 p-4 text-sm shadow-lg backdrop-blur-xl">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold tracking-tight text-amber-200">
          Order Preview · {conf.restaurant.name}
        </span>
        <span className="rounded-full border border-white/10 bg-white/10 px-2.5 py-0.5 font-mono text-[11px] text-slate-200">
          {conf.confirmation_id}
        </span>
      </div>
      <ul className="mt-2.5 space-y-1 text-slate-200">
        {conf.items.map((it) => (
          <li key={it.dish_id} className="flex justify-between">
            <span>
              {it.quantity}× {it.dish_name}
            </span>
            <span className="font-medium">{formatPaise(it.line_total_paise)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 font-semibold text-white">
        <span>Total ({conf.eta_minutes} min ETA)</span>
        <span className="text-base text-amber-300">{conf.total}</span>
      </div>
      <p className="mt-1 text-xs text-slate-400">Deliver to: {conf.delivery_address.line}</p>
      {conf.requires_reconfirm && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-xl border border-amber-400/25 bg-amber-500/15 px-3 py-2 text-xs text-amber-100">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          High-value order (&gt;₹2,000): requires double confirmation.
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-md shadow-amber-500/20 transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
        >
          Yes, Confirm Order
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [activeOrder, setActiveOrder] = useState<OrderView | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [conversationId] = useState(() => `conv_${Math.random().toString(36).slice(2, 10)}`);

  const [authTab, setAuthTab] = useState<'quick' | 'login' | 'signup'>('quick');
  const [quickDiet, setQuickDiet] = useState<'veg' | 'jain' | 'eggetarian' | 'nonveg'>('veg');
  const [quickCity, setQuickCity] = useState<string>('Bengaluru');
  const [quickAllergens, setQuickAllergens] = useState<string[]>(['peanut']);
  const [quickBudget, setQuickBudget] = useState<number>(500);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    fetch('/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setHealth(d as HealthInfo))
      .catch(() => {});
  }, []);

  const refreshAll = async (tok: string) => {
    const [pRes, cRes, oRes] = await Promise.all([fetchProfile(tok), fetchCart(tok), fetchOrders(tok)]);
    setUser(pRes.user);
    setCart(cRes.cart);
    setOrders(oRes.orders);
    if (oRes.orders.length > 0 && !activeOrder) {
      setActiveOrder(oRes.orders[0]);
    }
  };

  useEffect(() => {
    if (!token) return;
    refreshAll(token).catch(() => {
      localStorage.removeItem('twiggy_token');
      setToken(null);
    });
  }, [token]);

  useEffect(() => {
    if (!token || !activeOrder) return;
    if (activeOrder.status === 'DELIVERED' || activeOrder.status === 'CANCELLED') return;

    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(activeOrder.id)}/stream`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const parts = buf.split('\n\n');
          buf = parts.pop() ?? '';
          for (const part of parts) {
            const dataLine = part.split('\n').find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const ev = JSON.parse(dataLine.slice(6)) as { status?: OrderView['status']; to?: OrderView['status'] };
              const nextStatus = ev.status ?? ev.to;
              if (nextStatus) {
                setActiveOrder((prev) => (prev ? { ...prev, status: nextStatus } : prev));
                setOrders((prev) => prev.map((o) => (o.id === activeOrder.id ? { ...o, status: nextStatus } : o)));
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // aborted or disconnected
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [token, activeOrder?.id, activeOrder?.status]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      let res: { token: string; user: UserProfile };
      if (authTab === 'quick') {
        res = await createEvalToken({
          diet: quickDiet,
          allergens: quickAllergens,
          city: quickCity,
          budget: quickBudget,
        });
      } else if (authTab === 'login') {
        res = await loginUser(email, password);
      } else {
        res = await signupUser({
          email,
          password,
          display_name: displayName || email.split('@')[0],
          city: quickCity,
          diet: quickDiet === 'eggetarian' ? 'egg' : quickDiet,
          allergens: quickAllergens,
        });
      }
      localStorage.setItem('twiggy_token', res.token);
      setToken(res.token);
      setUser(res.user);
      setMessages([
        {
          id: 'welcome',
          role: 'assistant',
          content: `Welcome, **${res.user.display_name}**! I'm **Twiggy Genie** in **${res.user.city}** (diet: ${res.user.diet}, allergens: ${res.user.allergens.join(', ') || 'none'}). What would you like to eat today?`,
        },
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed');
    }
  };

  const handleSend = async (textOverride?: string) => {
    const msg = (textOverride ?? input).trim();
    if (!msg || !token || sending) return;
    setInput('');
    setSending(true);
    setErrorMsg(null);

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', content: msg };
    const assistantId = `a_${Date.now()}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      streaming: true,
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    try {
      await streamChat(token, msg, conversationId, (ev) => {
        if (ev.type === 'tool_result') {
          const entry = ev.entry as ToolTraceEntry;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, toolCalls: [...(m.toolCalls ?? []), entry] } : m)),
          );
        } else if (ev.type === 'confirmation_required') {
          const conf = ev.confirmation as ConfirmationView;
          setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, confirmation: conf } : m)));
        } else if (ev.type === 'cart_updated') {
          fetchCart(token).then((c) => setCart(c.cart)).catch(() => {});
        } else if (ev.type === 'order_placed') {
          const ord = ev.order as OrderView;
          setActiveOrder(ord);
          fetchOrders(token).then((o) => setOrders(o.orders)).catch(() => {});
          fetchCart(token).then((c) => setCart(c.cart)).catch(() => {});
        } else if (ev.type === 'token') {
          const delta = ev.delta as string;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m)),
          );
        } else if (ev.type === 'done') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: (ev.reply as string) || m.content,
                    toolCalls: (ev.tool_calls as ToolTraceEntry[]) ?? m.toolCalls,
                    streaming: false,
                  }
                : m,
            ),
          );
        } else if (ev.type === 'error') {
          setErrorMsg(String(ev.message ?? 'Genie error'));
        }
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Chat error');
    } finally {
      setSending(false);
    }
  };

  const handleCartQty = async (dishId: string, nextQty: number) => {
    if (!token || !cart) return;
    const prevCart = cart;
    const optimisticItems =
      nextQty <= 0
        ? cart.items.filter((i) => i.dish_id !== dishId)
        : cart.items.map((i) =>
            i.dish_id === dishId ? { ...i, quantity: nextQty, line_total_paise: i.unit_price_paise * nextQty } : i,
          );
    const subtotal_paise = optimisticItems.reduce((s, i) => s + i.line_total_paise, 0);
    setCart({
      ...cart,
      items: optimisticItems,
      item_count: optimisticItems.reduce((s, i) => s + i.quantity, 0),
      subtotal_paise,
      subtotal: formatPaise(subtotal_paise),
    });

    try {
      const res = await updateCartQty(token, dishId, nextQty);
      setCart(res.cart);
    } catch (err) {
      setCart(prevCart);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update cart');
    }
  };

  const handleVoiceInput = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void }; webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void } })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void } })
        .webkitSpeechRecognition;
    if (!SpeechRec) {
      setErrorMsg('Voice input is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript;
      if (transcript) setInput(transcript);
    };
    rec.onend = () => setListening(false);
    rec.start();
  };

  if (!token) {
    return (
      <div className="relative flex min-h-screen items-center justify-center p-4 text-slate-100">
        <MotionBackground />
        <div className="animate-message-in relative z-10 w-full max-w-md rounded-3xl border border-white/15 bg-slate-900/60 p-7 shadow-[0_24px_80px_-15px_rgba(0,0,0,0.75)] backdrop-blur-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 shadow-lg shadow-amber-500/25">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-white">Twiggy Genie</h1>
              <p className="text-xs text-slate-400">
                AI Food Ordering over MCP {health?.restaurants ? `· ${health.restaurants} restaurants` : ''}
              </p>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-black/30 p-1 text-xs font-medium">
            {(['quick', 'login', 'signup'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setAuthTab(t)}
                className={`rounded-lg py-2 capitalize transition ${
                  authTab === t
                    ? 'bg-amber-400 text-slate-950 shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {t === 'quick' ? 'Quick Profile' : t}
              </button>
            ))}
          </div>

          {errorMsg && (
            <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-950/40 p-3 text-xs text-rose-200 backdrop-blur-md">
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleAuth} className="mt-4 space-y-3.5 text-sm">
            {authTab !== 'quick' && (
              <>
                {authTab === 'signup' && (
                  <input
                    className="w-full rounded-xl border border-white/10 bg-black/35 px-3.5 py-2.5 text-white outline-none transition focus:border-amber-400/60"
                    placeholder="Display Name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                )}
                <input
                  type="email"
                  required
                  className="w-full rounded-xl border border-white/10 bg-black/35 px-3.5 py-2.5 text-white outline-none transition focus:border-amber-400/60"
                  placeholder="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input
                  type="password"
                  required
                  className="w-full rounded-xl border border-white/10 bg-black/35 px-3.5 py-2.5 text-white outline-none transition focus:border-amber-400/60"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </>
            )}

            {authTab !== 'login' && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-xs font-medium text-slate-400">City</label>
                    <select
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-white outline-none transition focus:border-amber-400/60"
                      value={quickCity}
                      onChange={(e) => setQuickCity(e.target.value)}
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c} className="bg-slate-900">
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-slate-400">Diet</label>
                    <select
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-white outline-none transition focus:border-amber-400/60"
                      value={quickDiet}
                      onChange={(e) => setQuickDiet(e.target.value as typeof quickDiet)}
                    >
                      <option value="veg" className="bg-slate-900">Veg</option>
                      <option value="jain" className="bg-slate-900">Jain</option>
                      <option value="eggetarian" className="bg-slate-900">Eggetarian</option>
                      <option value="nonveg" className="bg-slate-900">Non-Veg</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-medium text-slate-400">Allergens</label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {ALLERGENS.map((a) => {
                      const active = quickAllergens.includes(a);
                      return (
                        <button
                          key={a}
                          type="button"
                          onClick={() =>
                            setQuickAllergens((prev) => (active ? prev.filter((x) => x !== a) : [...prev, a]))
                          }
                          className={`rounded-full border px-3 py-1 text-xs transition active:scale-95 ${
                            active
                              ? 'border-amber-400/60 bg-amber-400/20 text-amber-200'
                              : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                          }`}
                        >
                          {a}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {authTab === 'quick' && (
                  <div>
                    <label className="text-xs font-medium text-slate-400">Default Budget (₹)</label>
                    <input
                      type="number"
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2 text-white outline-none transition focus:border-amber-400/60"
                      value={quickBudget}
                      onChange={(e) => setQuickBudget(Number(e.target.value))}
                    />
                  </div>
                )}
              </>
            )}

            <button
              type="submit"
              className="w-full rounded-2xl bg-gradient-to-r from-amber-400 to-amber-500 py-3 font-semibold text-slate-950 shadow-lg shadow-amber-500/25 transition hover:brightness-110 active:scale-[0.99]"
            >
              {authTab === 'quick' ? 'Start Ordering with Genie' : authTab === 'login' ? 'Log In' : 'Create Account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-screen flex-col text-slate-100 lg:grid lg:grid-cols-[290px_1fr_350px]">
      <MotionBackground />

      {/* Left Sidebar: Profile & Orders */}
      <aside className="relative z-10 flex flex-col border-b border-white/10 bg-slate-900/45 p-4 backdrop-blur-2xl lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 shadow-md shadow-amber-500/20">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="font-semibold tracking-tight text-white">Twiggy Genie</span>
          </div>
          <button
            type="button"
            title="Sign out"
            onClick={() => {
              localStorage.removeItem('twiggy_token');
              setToken(null);
              setUser(null);
              setMessages([]);
            }}
            className="rounded-xl p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white active:scale-95"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>

        {user && (
          <div className="mt-4 rounded-2xl border border-white/10 bg-black/30 p-3.5 text-xs backdrop-blur-xl">
            <div className="flex items-center gap-2 font-semibold text-white">
              <User className="h-4 w-4 text-amber-400" />
              {user.display_name}
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-slate-400">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span>
                {user.city} · {user.address.line}
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <span className="rounded-full border border-emerald-400/25 bg-emerald-500/15 px-2.5 py-0.5 text-emerald-300">
                {user.diet}
              </span>
              {user.allergens.map((a) => (
                <span
                  key={a}
                  className="rounded-full border border-rose-400/25 bg-rose-500/15 px-2.5 py-0.5 text-rose-300"
                >
                  no {a}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="mt-5 flex-1 overflow-y-auto">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Recent Orders</h2>
          <div className="mt-2 space-y-2">
            {orders.length === 0 && <p className="text-xs text-slate-500">No orders yet.</p>}
            {orders.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => setActiveOrder(o)}
                className={`w-full rounded-2xl border p-3 text-left text-xs transition active:scale-[0.99] ${
                  activeOrder?.id === o.id
                    ? 'border-amber-400/50 bg-amber-400/10 shadow-md shadow-amber-500/5'
                    : 'border-white/10 bg-black/25 hover:border-white/20 hover:bg-white/5'
                }`}
              >
                <div className="flex items-center justify-between font-semibold text-white">
                  <span className="truncate">{o.restaurant.name}</span>
                  <span>{o.total}</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-slate-400">
                  <span className="font-mono text-[10px]">{o.id.slice(0, 12)}…</span>
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                    {o.status}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Center: Streaming Genie Chat */}
      <main className="relative z-10 flex min-h-0 flex-1 flex-col bg-black/15 backdrop-blur-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/35 px-5 py-3 backdrop-blur-xl">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Code-enforced diet, allergen, confirmation &amp; prompt-injection guardrails</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            <Cpu className="h-3 w-3 text-amber-400" />
            <span>{health?.llm ? `${health.llm.provider} · ${health.llm.model}` : 'MCP Engine Active'}</span>
          </div>
        </header>

        {errorMsg && (
          <div className="mx-5 mt-3 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3.5 py-2 text-xs text-rose-200 backdrop-blur-md">
            {errorMsg}
          </div>
        )}

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 && (
            <div className="animate-message-in mx-auto mt-12 max-w-lg text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-3xl border border-amber-400/30 bg-amber-400/15 shadow-lg shadow-amber-500/10 backdrop-blur-xl">
                <Sparkles className="h-7 w-7 text-amber-300" />
              </div>
              <h2 className="mt-4 text-xl font-semibold tracking-tight text-white">Ask Genie to order for you</h2>
              <p className="mt-1.5 text-xs text-slate-400">
                Natural language, Hinglish, or multi-turn edits. Every MCP tool call is traced live.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp}
                    type="button"
                    onClick={() => handleSend(qp)}
                    className="rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs text-slate-200 backdrop-blur-md transition hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-white active:scale-95"
                  >
                    {qp}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={`animate-message-in flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-gradient-to-br from-amber-400 to-amber-500 font-medium text-slate-950 shadow-lg shadow-amber-500/20'
                    : 'border border-white/10 bg-slate-900/65 text-slate-100 shadow-lg backdrop-blur-xl'
                }`}
              >
                <div className="whitespace-pre-wrap">{m.content || (m.streaming ? 'Thinking via MCP…' : '')}</div>
                {m.toolCalls && m.toolCalls.length > 0 && <ToolTraceList calls={m.toolCalls} />}
                {m.confirmation && (
                  <ConfirmationCard
                    conf={m.confirmation}
                    disabled={sending}
                    onConfirm={() => handleSend('yes')}
                  />
                )}
              </div>
            </div>
          ))}
          <div ref={chatEndRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="border-t border-white/10 bg-slate-900/35 p-4 backdrop-blur-xl"
        >
          <div className="flex items-center gap-2 rounded-2xl border border-white/15 bg-black/40 px-3.5 py-2 shadow-inner transition focus-within:border-amber-400/50">
            <button
              type="button"
              onClick={handleVoiceInput}
              title="Voice input"
              className={`rounded-xl p-2 transition active:scale-95 ${
                listening ? 'bg-rose-500 text-white' : 'text-slate-400 hover:bg-white/10 hover:text-white'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <input
              className="flex-1 bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
              placeholder="Ask Genie (e.g. 'spicy veg under 300 in 30 min, no peanuts')…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 p-2 text-slate-950 shadow-md shadow-amber-500/20 transition hover:brightness-110 active:scale-95 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </form>
      </main>

      {/* Right Sidebar: Live Cart & Order Tracker */}
      <aside className="relative z-10 flex flex-col border-t border-white/10 bg-slate-900/45 p-4 backdrop-blur-2xl lg:border-l lg:border-t-0">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShoppingBag className="h-4 w-4 text-amber-400" />
            Live Cart
          </h2>
          {cart && cart.items.length > 0 && (
            <button
              type="button"
              onClick={() => token && clearCartApi(token).then((c) => setCart(c.cart))}
              className="text-xs text-slate-400 transition hover:text-rose-400"
            >
              Clear
            </button>
          )}
        </div>

        <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 p-3.5 text-xs backdrop-blur-xl">
          {!cart || cart.items.length === 0 ? (
            <p className="text-slate-500">Your cart is empty. Ask Genie to find a dish!</p>
          ) : (
            <>
              <div className="font-semibold text-amber-300">{cart.restaurant?.name}</div>
              <div className="mt-2.5 space-y-2.5">
                {cart.items.map((it) => (
                  <div key={it.dish_id} className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-white">{it.name}</div>
                      <div className="text-slate-400">{formatPaise(it.line_total_paise)}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleCartQty(it.dish_id, it.quantity - 1)}
                        className="rounded-lg bg-white/10 p-1 transition hover:bg-white/20 active:scale-90"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center font-semibold">{it.quantity}</span>
                      <button
                        type="button"
                        onClick={() => handleCartQty(it.dish_id, it.quantity + 1)}
                        className="rounded-lg bg-white/10 p-1 transition hover:bg-white/20 active:scale-90"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCartQty(it.dish_id, 0)}
                        className="rounded-lg p-1 text-slate-500 transition hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-2.5 font-semibold text-white">
                <span>Subtotal</span>
                <span className="text-amber-300">{cart.subtotal}</span>
              </div>
            </>
          )}
        </div>

        {/* Live Order Tracker */}
        {activeOrder && (
          <div className="animate-message-in mt-5 rounded-2xl border border-white/10 bg-black/30 p-4 text-xs backdrop-blur-xl">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-semibold text-white">
                <Clock className="h-4 w-4 text-amber-400" />
                Live Order Tracker
              </span>
              <span className="font-mono text-[10px] text-slate-400">{activeOrder.id.slice(0, 10)}</span>
            </div>
            <p className="mt-1 text-slate-400">
              {activeOrder.restaurant.name} · {activeOrder.total}
            </p>

            {activeOrder.status === 'CANCELLED' ? (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-400/25 bg-rose-500/15 p-2.5 text-rose-200">
                <XCircle className="h-4 w-4" />
                Order Cancelled
              </div>
            ) : (
              <div className="mt-3.5 space-y-2.5">
                {ORDER_STEPS.map((st, idx) => {
                  const curIdx = ORDER_STEPS.indexOf(activeOrder.status as (typeof ORDER_STEPS)[number]);
                  const done = idx <= curIdx;
                  const active = idx === curIdx && activeOrder.status !== 'DELIVERED';
                  return (
                    <div key={st} className="flex items-center gap-2.5">
                      <CheckCircle2
                        className={`h-4 w-4 transition ${
                          active
                            ? 'animate-pulse text-amber-400'
                            : done
                              ? 'text-emerald-400'
                              : 'text-slate-700'
                        }`}
                      />
                      <span className={done ? 'font-medium text-white' : 'text-slate-500'}>{st}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {(activeOrder.status === 'PLACED' || activeOrder.status === 'ACCEPTED') && (
              <button
                type="button"
                onClick={() =>
                  token &&
                  cancelOrderApi(token, activeOrder.id).then((r) => {
                    setActiveOrder(r.order);
                    setOrders((prev) => prev.map((o) => (o.id === r.order.id ? r.order : o)));
                  })
                }
                className="mt-3.5 w-full rounded-xl border border-rose-500/35 py-2 text-rose-300 transition hover:bg-rose-500/10 active:scale-[0.98]"
              >
                Cancel Order
              </button>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
