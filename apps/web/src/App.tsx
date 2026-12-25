import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  Check,
  CheckCircle2,
  ChefHat,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Cpu,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  PackageCheck,
  Plus,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  Terminal,
  User,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  type AuthResponse,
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
type OrderStep = (typeof ORDER_STEPS)[number];

const STEP_META: Record<OrderStep, { label: string; caption: string; icon: LucideIcon }> = {
  PLACED: { label: 'Placed', caption: 'Order placed — waiting for the restaurant', icon: ClipboardCheck },
  ACCEPTED: { label: 'Accepted', caption: 'Restaurant accepted your order', icon: Store },
  PREPARING: { label: 'Preparing', caption: 'Your food is being freshly prepared', icon: ChefHat },
  OUT_FOR_DELIVERY: { label: 'On the way', caption: 'Rider is on the way to you', icon: Bike },
  DELIVERED: { label: 'Delivered', caption: 'Delivered — enjoy your meal!', icon: PackageCheck },
};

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
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#04050b]">
      <div className="aurora-sheen" />
      <div className="aurora-orb aurora-gold -left-40 -top-40 h-[620px] w-[620px]" />
      <div className="aurora-orb aurora-emerald -bottom-48 -right-32 h-[700px] w-[700px]" />
      <div className="aurora-orb aurora-violet left-[30%] top-[22%] h-[560px] w-[560px]" />
      <div className="aurora-orb aurora-rose right-[18%] -top-24 h-[380px] w-[380px]" />
      <div className="bg-mesh-grid absolute inset-0 opacity-50" />
      <div className="aurora-vignette absolute inset-0" />
    </div>
  );
}

/** Genie emblem with a rotating conic highlight ring and a breathing radial halo behind it. */
function GenieEmblem({ size = 'lg' }: { size?: 'sm' | 'lg' }) {
  const box = size === 'lg' ? 'h-16 w-16 rounded-[22px]' : 'h-11 w-11 rounded-2xl';
  const icon = size === 'lg' ? 'h-8 w-8' : 'h-5 w-5';
  const ringInset = size === 'lg' ? '-inset-3' : '-inset-2';
  const haloInset = size === 'lg' ? '-inset-8' : '-inset-5';
  return (
    <div className={`relative shrink-0 ${size === 'lg' ? 'mx-auto h-16 w-16' : 'h-11 w-11'}`}>
      <div aria-hidden="true" className={`genie-halo absolute ${haloInset}`} />
      <div aria-hidden="true" className={`genie-ring-glow absolute ${ringInset} opacity-70`} />
      <div aria-hidden="true" className={`genie-ring absolute ${ringInset}`} />
      <div
        className={`relative flex ${box} items-center justify-center bg-gradient-to-br from-amber-300 via-amber-400 to-amber-600 text-slate-950 shadow-[0_10px_40px_-8px_rgba(251,191,36,0.6)] ring-1 ring-white/30`}
      >
        <Sparkles className={icon} />
      </div>
    </div>
  );
}

/** Animated streaming waveform shown while Genie is thinking or running MCP tools. */
function ThinkingIndicator({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2.5 py-0.5" role="status" aria-live="polite">
      <div aria-hidden="true" className="genie-wave flex h-4 items-end gap-[3px]">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} style={{ animationDelay: `${i * 0.13}s` }} />
        ))}
      </div>
      <span className="genie-shimmer-text text-xs font-medium tracking-wide">{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lightweight markdown: **bold**, *italic*, `code`, "- bullet", "1. numbered", "# heading"
// ---------------------------------------------------------------------------

type MdBlock =
  | { kind: 'p'; lines: string[] }
  | { kind: 'h'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: Array<{ n: string; text: string }> };

// Unclosed `**` / backtick (mid-stream) runs to end of line so raw markers never flash in the bubble.
const INLINE_MD_RE = /(\*\*[^*\n]+?(?:\*\*|$)|`[^`\n]+(?:`|$)|\*(?![\s*])[^*\n]+?(?<!\s)\*)/g;

function parseMarkdownBlocks(content: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  for (const raw of content.replace(/\r\n?/g, '\n').split('\n')) {
    const last = blocks[blocks.length - 1];
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(raw);
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(raw);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(raw);
    if (bullet) {
      const text = bullet[1] ?? '';
      if (last?.kind === 'ul') last.items.push(text);
      else blocks.push({ kind: 'ul', items: [text] });
    } else if (numbered) {
      const item = { n: numbered[1] ?? '', text: numbered[2] ?? '' };
      if (last?.kind === 'ol') last.items.push(item);
      else blocks.push({ kind: 'ol', items: [item] });
    } else if (heading) {
      blocks.push({ kind: 'h', text: heading[1] ?? '' });
    } else if (raw.trim() === '') {
      // Blank line closes the current block; the next text starts a new paragraph.
      if (last && !(last.kind === 'p' && last.lines.length === 0)) blocks.push({ kind: 'p', lines: [] });
    } else if (last?.kind === 'p') {
      last.lines.push(raw);
    } else {
      blocks.push({ kind: 'p', lines: [raw] });
    }
  }
  return blocks.filter((b) => !(b.kind === 'p' && b.lines.length === 0));
}

function FormattedMessage({
  content,
  tone,
  trailing,
}: {
  content: string;
  tone: 'assistant' | 'user';
  trailing?: React.ReactNode;
}) {
  const strongCls = tone === 'assistant' ? 'font-semibold text-white' : 'font-semibold text-slate-950';
  const emCls = tone === 'assistant' ? 'italic text-slate-200' : 'italic';
  const codeCls =
    tone === 'assistant'
      ? 'rounded-md border border-white/10 bg-white/10 px-1.5 py-[1px] font-mono text-[0.85em] text-amber-200'
      : 'rounded-md bg-black/10 px-1.5 py-[1px] font-mono text-[0.85em] text-slate-900';
  const bulletCls = tone === 'assistant' ? 'bg-amber-400/80' : 'bg-slate-900/70';
  const numCls = tone === 'assistant' ? 'text-amber-300' : 'text-slate-900';

  const inline = (text: string, key: string): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    let cursor = 0;
    let i = 0;
    const plain = (s: string) => s.replace(/\*\*/g, '');
    for (const m of text.matchAll(INLINE_MD_RE)) {
      const idx = m.index ?? 0;
      const tok = m[0];
      if (idx > cursor) out.push(plain(text.slice(cursor, idx)));
      if (tok.startsWith('**')) {
        out.push(
          <strong key={`${key}-${i}`} className={strongCls}>
            {tok.slice(2).replace(/\*\*$/, '')}
          </strong>,
        );
      } else if (tok.startsWith('`')) {
        out.push(
          <code key={`${key}-${i}`} className={codeCls}>
            {tok.slice(1).replace(/`$/, '')}
          </code>,
        );
      } else {
        out.push(
          <em key={`${key}-${i}`} className={emCls}>
            {tok.slice(1, -1)}
          </em>,
        );
      }
      cursor = idx + tok.length;
      i += 1;
    }
    if (cursor < text.length) out.push(plain(text.slice(cursor)));
    return out;
  };

  const blocks = parseMarkdownBlocks(content);
  const lastIdx = blocks.length - 1;

  return (
    <div className="space-y-2">
      {blocks.map((b, bi) => {
        const tail = bi === lastIdx ? trailing : null;
        if (b.kind === 'h') {
          return (
            <p key={bi} className={`${strongCls} tracking-tight`}>
              {inline(b.text, `h${bi}`)}
              {tail}
            </p>
          );
        }
        if (b.kind === 'ul') {
          return (
            <ul key={bi} className="space-y-1">
              {b.items.map((it, ii) => (
                <li key={ii} className="flex gap-2">
                  <span aria-hidden="true" className={`mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full ${bulletCls}`} />
                  <span className="min-w-0">
                    {inline(it, `u${bi}-${ii}`)}
                    {ii === b.items.length - 1 && tail}
                  </span>
                </li>
              ))}
            </ul>
          );
        }
        if (b.kind === 'ol') {
          return (
            <ol key={bi} className="space-y-1">
              {b.items.map((it, ii) => (
                <li key={ii} className="flex gap-2">
                  <span className={`min-w-[1.1rem] shrink-0 font-semibold tabular-nums ${numCls}`}>{it.n}.</span>
                  <span className="min-w-0">
                    {inline(it.text, `o${bi}-${ii}`)}
                    {ii === b.items.length - 1 && tail}
                  </span>
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={bi}>
            {b.lines.map((ln, li) => (
              <React.Fragment key={li}>
                {li > 0 && <br />}
                {inline(ln, `p${bi}-${li}`)}
              </React.Fragment>
            ))}
            {tail}
          </p>
        );
      })}
      {blocks.length === 0 && trailing}
    </div>
  );
}

/** Horizontal animated progress bar with pulsing step nodes. */
function OrderProgress({ status, etaMinutes }: { status: OrderStep; etaMinutes: number }) {
  const curIdx = ORDER_STEPS.indexOf(status);
  const delivered = status === 'DELIVERED';
  const pct = (Math.max(curIdx, 0) / (ORDER_STEPS.length - 1)) * 100;
  const meta = STEP_META[status];

  return (
    <div className="mt-4">
      <div
        role="progressbar"
        aria-label="Order progress"
        aria-valuemin={1}
        aria-valuemax={ORDER_STEPS.length}
        aria-valuenow={curIdx + 1}
        aria-valuetext={meta.label}
        className="relative"
      >
        {/* Track spans node centres: columns are 20% wide, so centres sit at 10% … 90%. */}
        <div className="absolute left-[10%] right-[10%] top-[13px] h-[3px] overflow-hidden rounded-full bg-white/10">
          <div
            className="tracker-fill h-full rounded-full"
            data-complete={delivered ? 'true' : 'false'}
            style={{ width: `${pct}%` }}
          />
        </div>
        <ol className="relative grid grid-cols-5">
          {ORDER_STEPS.map((st, idx) => {
            const done = idx < curIdx || (delivered && idx === curIdx);
            const active = idx === curIdx && !delivered;
            const Icon = STEP_META[st].icon;
            return (
              <li key={st} className="flex min-w-0 flex-col items-center gap-1.5">
                <span
                  className={`relative flex h-[28px] w-[28px] items-center justify-center rounded-full border transition-colors duration-500 ${
                    active
                      ? 'tracker-node-active border-amber-300/80 bg-gradient-to-br from-amber-300 to-amber-500 text-slate-950'
                      : done
                        ? 'tracker-node-done border-emerald-300/50 bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-950 shadow-[0_0_12px_rgba(52,211,153,0.45)]'
                        : 'border-white/15 bg-slate-900/80 text-slate-500'
                  }`}
                >
                  {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : <Icon className="h-3.5 w-3.5" />}
                </span>
                <span
                  className={`w-full truncate text-center text-[10px] leading-tight ${
                    active ? 'font-semibold text-amber-200' : done ? 'font-medium text-slate-200' : 'text-slate-500'
                  }`}
                >
                  {STEP_META[st].label}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      <div
        className={`mt-3.5 flex items-center gap-2 rounded-xl border px-3 py-2 ${
          delivered ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200' : 'border-white/10 bg-white/5 text-slate-200'
        }`}
        aria-live="polite"
      >
        {delivered ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
        ) : (
          <span aria-hidden="true" className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75 motion-safe:animate-ping" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{meta.caption}</span>
        {!delivered && etaMinutes > 0 && (
          <span className="shrink-0 rounded-full bg-black/30 px-2 py-0.5 font-mono text-[10px] text-amber-300">
            ETA {etaMinutes}m
          </span>
        )}
      </div>
    </div>
  );
}

function ToolTraceList({ calls }: { calls: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  if (!calls.length) return null;

  return (
    <div className="mt-2.5 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-white/10 bg-black/35 text-xs backdrop-blur-md">
      <button
        type="button"
        aria-expanded={open}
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
            <div key={tc.id} className="min-w-0 rounded-lg border border-white/5 bg-black/50 p-2.5 font-mono text-[11px]">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span
                  className={`min-w-0 [overflow-wrap:anywhere] ${tc.isError ? 'text-rose-400' : 'text-emerald-400'}`}
                >
                  {tc.name}({JSON.stringify(tc.args)})
                </span>
                <span className="shrink-0 text-slate-500">{tc.durationMs}ms</span>
              </div>
              <pre className="mt-1.5 max-h-40 max-w-full overflow-auto whitespace-pre-wrap text-slate-400 [overflow-wrap:anywhere]">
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
    <div className="shimmer-border animate-message-in mt-3 min-w-0 rounded-2xl bg-gradient-to-br from-amber-500/15 via-amber-950/25 to-black/40 p-4 text-sm shadow-[0_18px_50px_-20px_rgba(251,191,36,0.45)] backdrop-blur-xl">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-semibold tracking-tight text-amber-200">
          Order Preview · {conf.restaurant.name}
        </span>
        <span className="max-w-full truncate rounded-full border border-white/10 bg-white/10 px-2.5 py-0.5 font-mono text-[11px] text-slate-200">
          {conf.confirmation_id}
        </span>
      </div>
      <ul className="mt-2.5 space-y-1 text-slate-200">
        {conf.items.map((it) => (
          <li key={it.dish_id} className="flex justify-between gap-3">
            <span className="min-w-0">
              {it.quantity}× {it.dish_name}
            </span>
            <span className="shrink-0 font-medium">{formatPaise(it.line_total_paise)}</span>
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
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    chatEndRef.current?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'end' });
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
      let res: AuthResponse;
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
      if (!res?.token) throw new Error('Authentication failed: no session token returned');

      // `/api/eval/token` returns only `{ token }` (sometimes `{ token, profile }`), so hydrate the
      // profile ourselves. A failed profile fetch must never surface as an auth error banner.
      let profile: UserProfile | null = res.user ?? res.profile ?? null;
      if (!profile) {
        try {
          profile = (await fetchProfile(res.token)).user ?? null;
        } catch {
          profile = null;
        }
      }

      localStorage.setItem('twiggy_token', res.token);
      if (profile) setUser(profile);
      setToken(res.token);

      const name =
        profile?.display_name?.trim() || displayName.trim() || (email ? email.split('@')[0] : '') || 'there';
      const city = profile?.city ?? quickCity;
      const diet = profile?.diet ?? quickDiet;
      const allergens = profile?.allergens ?? quickAllergens;
      setMessages([
        {
          id: 'welcome',
          role: 'assistant',
          content: `Welcome, **${name}**! I'm **Twiggy Genie** in **${city}** (diet: ${diet}, allergens: ${allergens.join(', ') || 'none'}). What would you like to eat today?`,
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
        <div className="float-soft relative z-10 w-full max-w-md">
        <div className="shimmer-border animate-message-in w-full rounded-3xl bg-slate-900/60 p-7 shadow-[0_24px_80px_-15px_rgba(0,0,0,0.75),0_0_60px_-30px_rgba(251,191,36,0.5)] backdrop-blur-2xl">
          <div className="flex items-center gap-4">
            <GenieEmblem size="sm" />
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
      </div>
    );
  }

  return (
    <div className="relative flex h-screen flex-col text-slate-100 lg:grid lg:grid-cols-[290px_minmax(0,1fr)_350px] lg:grid-rows-1 lg:overflow-hidden">
      <MotionBackground />

      {/* Left Sidebar: Profile & Orders */}
      <aside className="relative z-10 flex min-h-0 min-w-0 flex-col border-b border-white/10 bg-slate-900/45 p-4 backdrop-blur-2xl lg:border-b-0 lg:border-r">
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
      <main className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-black/15 backdrop-blur-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/35 px-5 py-3 backdrop-blur-xl">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Code-enforced diet, allergen, confirmation &amp; prompt-injection guardrails</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 motion-safe:animate-pulse" />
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
            <div className="animate-message-in mx-auto mt-14 max-w-lg text-center">
              <GenieEmblem size="lg" />
              <h2 className="mt-8 bg-gradient-to-r from-amber-100 via-white to-emerald-100 bg-clip-text text-2xl font-semibold tracking-tight text-transparent">
                Ask Genie to order for you
              </h2>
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

          {messages.map((m) => {
            const lastTool = m.toolCalls?.[m.toolCalls.length - 1];
            const thinkingLabel = lastTool ? `Running ${lastTool.name}…` : 'Genie is thinking via MCP…';
            return (
            <div
              key={m.id}
              className={`animate-message-in flex min-w-0 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`min-w-0 max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed [overflow-wrap:anywhere] ${
                  m.role === 'user'
                    ? 'bg-gradient-to-br from-amber-400 to-amber-500 font-medium text-slate-950 shadow-lg shadow-amber-500/20'
                    : 'border border-white/10 bg-slate-900/65 text-slate-100 shadow-lg backdrop-blur-xl'
                }`}
              >
                {m.content ? (
                  <FormattedMessage
                    content={m.content}
                    tone={m.role}
                    trailing={m.streaming ? <span aria-hidden="true" className="streaming-caret" /> : undefined}
                  />
                ) : (
                  m.streaming && <ThinkingIndicator label={thinkingLabel} />
                )}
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
            );
          })}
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
      <aside className="relative z-10 flex min-h-0 min-w-0 flex-col border-t border-white/10 bg-slate-900/45 p-4 backdrop-blur-2xl lg:overflow-y-auto lg:border-l lg:border-t-0">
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
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-white">
                <Clock className="h-4 w-4 text-amber-400" />
                Live Order Tracker
              </span>
              <span className="truncate font-mono text-[10px] text-slate-400">{activeOrder.id.slice(0, 10)}</span>
            </div>
            <p className="mt-1 truncate text-slate-400">
              {activeOrder.restaurant.name} · {activeOrder.total}
            </p>

            {activeOrder.status === 'CANCELLED' ? (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-400/25 bg-rose-500/15 p-2.5 text-rose-200">
                <XCircle className="h-4 w-4" />
                Order Cancelled
              </div>
            ) : (
              <OrderProgress status={activeOrder.status} etaMinutes={activeOrder.eta_minutes} />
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
