import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  Bike,
  Check,
  CheckCircle2,
  ChefHat,
  ChevronRight,
  ClipboardCheck,
  Clock,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  PackageCheck,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Store,
  Terminal,
  Trash2,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  type AuthResponse,
  cancelOrderApi,
  clearCartApi,
  createEvalToken,
  fetchCart,
  fetchHealth,
  fetchOrders,
  fetchProfile,
  loginUser,
  signupUser,
  streamChat,
  updateCartQty,
} from './api';
import type {
  CartItem,
  CartView,
  ChatMessage,
  ConfirmationView,
  HealthInfo,
  OrderView,
  ToolTraceEntry,
  UserProfile,
} from './types';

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

const DIET_LABEL: Record<UserProfile['diet'], string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  egg: 'Eggetarian',
  nonveg: 'Non-veg',
};

type VegType = CartItem['veg_type'];

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toFixed(0)}`;
}

function dietToVegType(diet: UserProfile['diet']): VegType {
  if (diet === 'nonveg') return 'nonveg';
  if (diet === 'egg') return 'egg';
  return 'veg';
}

function initialsOf(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join('');
  return initials || 'T';
}

function orderStatusLabel(status: OrderView['status']): string {
  return status === 'CANCELLED' ? 'Cancelled' : STEP_META[status].label;
}

function orderStatusTone(status: OrderView['status']): string {
  if (status === 'DELIVERED') return 'bg-herb-tint text-herb';
  if (status === 'CANCELLED') return 'bg-allergen-tint text-allergen';
  return 'bg-saffron-tint text-saffron-deep';
}

// ---------------------------------------------------------------------------
// Brand & ambient
// ---------------------------------------------------------------------------

/** Warm daylight canvas with two slow apricot / sage washes. Purely decorative. */
function AmbientCanvas() {
  return (
    <div aria-hidden="true" className="ambient">
      <div className="ambient-wash ambient-wash--apricot" />
      <div className="ambient-wash ambient-wash--sage" />
      <div className="ambient-wash ambient-wash--peach" />
    </div>
  );
}

/** Twiggy mark: a serving cloche whose handle is a fresh sprout. */
function BrandMark({ size = 32, className = '' }: { size?: number; className?: string }) {
  const glyph = Math.round(size * 0.64);
  return (
    <span
      aria-hidden="true"
      className={`brand-tile inline-flex shrink-0 items-center justify-center text-white ${className}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
    >
      <svg
        viewBox="0 0 24 24"
        width={glyph}
        height={glyph}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 17.5a7 7 0 0 1 14 0" />
        <path d="M3.5 17.5h17" />
        <path d="M12 10.25c-.1-2.3 1.2-3.9 3.6-4.25.15 2.3-1.15 3.9-3.6 4.25Z" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

function Wordmark() {
  return (
    <span className="font-display tracking-[-0.015em]">
      <span className="font-semibold text-ink">Twiggy</span> <span className="font-medium text-ink-3">Genie</span>
    </span>
  );
}

/** Indian food-type mark: green dot for veg, amber dot for egg, brown triangle for non-veg. */
function VegMark({ type, className = '' }: { type: VegType; className?: string }) {
  const color = type === 'veg' ? '#15803D' : type === 'egg' ? '#CA8A04' : '#8B3A1A';
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return (
    <svg viewBox="0 0 12 12" className={`h-3 w-3 shrink-0 ${className}`} role="img" aria-label={label}>
      <rect x="0.75" y="0.75" width="10.5" height="10.5" rx="2" fill="#fff" stroke={color} strokeWidth="1.25" />
      {type === 'nonveg' ? (
        <path d="M6 3.3 8.6 8.1H3.4Z" fill={color} />
      ) : (
        <circle cx="6" cy="6" r="2.5" fill={color} />
      )}
    </svg>
  );
}

/** Quiet typing indicator shown while Genie is thinking or running MCP tools. */
function ThinkingIndicator({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2.5 py-0.5" role="status" aria-live="polite">
      <span aria-hidden="true" className="typing-dots">
        <span />
        <span />
        <span />
      </span>
      <span className="text-[13px] text-ink-3">{label}</span>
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
  const strongCls = tone === 'assistant' ? 'font-semibold text-ink' : 'font-semibold text-white';
  const emCls = tone === 'assistant' ? 'italic text-ink-2' : 'italic';
  const codeCls =
    tone === 'assistant'
      ? 'rounded-md border border-line bg-well/70 px-1.5 py-[1px] font-mono text-[0.85em] text-saffron-deep'
      : 'rounded-md bg-white/20 px-1.5 py-[1px] font-mono text-[0.85em] text-white';
  const bulletCls = tone === 'assistant' ? 'bg-saffron/70' : 'bg-white/80';
  const numCls = tone === 'assistant' ? 'text-saffron-deep' : 'text-white/90';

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

/** Horizontal order stepper: Placed → Accepted → Preparing → On the way → Delivered. */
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
        <div className="absolute left-[10%] right-[10%] top-[13px] h-[2px] overflow-hidden rounded-full bg-black/[0.07]">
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
                  className={`relative flex h-7 w-7 items-center justify-center rounded-full border transition-colors duration-500 ${
                    active
                      ? 'tracker-node-active border-saffron bg-white text-saffron'
                      : done
                        ? 'tracker-node-done border-herb bg-herb text-white'
                        : 'border-line-strong bg-white text-ink-4'
                  }`}
                >
                  {done ? <Check className="h-3.5 w-3.5" strokeWidth={2.75} /> : <Icon className="h-3.5 w-3.5" />}
                </span>
                <span
                  className={`w-full truncate text-center text-[10.5px] leading-tight ${
                    active ? 'font-semibold text-ink' : done ? 'font-medium text-ink-2' : 'text-ink-4'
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
        className={`mt-4 flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[12.5px] ${
          delivered ? 'bg-herb-tint text-herb' : 'bg-well/70 text-ink-2'
        }`}
        aria-live="polite"
      >
        {delivered ? (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        ) : (
          <span aria-hidden="true" className="live-dot live-dot--saffron" />
        )}
        <span className="min-w-0 flex-1 truncate">{meta.caption}</span>
        {!delivered && etaMinutes > 0 && (
          <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold tabular-nums text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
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
    <div className="code-surface mt-3 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-line text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-ink-2 transition hover:bg-black/[0.025] hover:text-ink"
      >
        <span className="flex items-center gap-2 font-medium">
          <Terminal className="h-3.5 w-3.5 text-ink-3" />
          MCP Tool Trace
          <span className="rounded-full bg-black/[0.05] px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-ink-2">
            {calls.length}
          </span>
        </span>
        <ChevronRight
          className={`h-3.5 w-3.5 text-ink-3 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div className="animate-rise space-y-2 border-t border-line p-2.5">
          {calls.map((tc) => (
            <div key={tc.id} className="min-w-0 rounded-lg border border-line bg-white p-2.5 font-mono text-[11px]">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span className="flex min-w-0 items-start gap-1.5 [overflow-wrap:anywhere]">
                  <span
                    aria-hidden="true"
                    className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full ${tc.isError ? 'bg-allergen' : 'bg-herb'}`}
                  />
                  <span className="min-w-0">
                    <span className={`font-semibold ${tc.isError ? 'text-allergen' : 'text-herb'}`}>{tc.name}</span>
                    <span className="text-ink-3">({JSON.stringify(tc.args)})</span>
                  </span>
                </span>
                <span className="shrink-0 tabular-nums text-ink-4">{tc.durationMs}ms</span>
              </div>
              <pre className="mt-1.5 max-h-40 max-w-full overflow-auto whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">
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
    <div className="animate-rise mt-3 min-w-0 overflow-hidden rounded-xl border border-line bg-[#fffdfa] text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <div className="flex min-w-0 items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">Order Preview</p>
          <p className="mt-0.5 truncate font-semibold tracking-tight text-ink">{conf.restaurant.name}</p>
        </div>
        <span className="max-w-[45%] shrink-0 truncate rounded-md bg-well px-2 py-0.5 font-mono text-[10.5px] text-ink-2">
          {conf.confirmation_id}
        </span>
      </div>

      <ul className="mt-3 space-y-1.5 px-4 text-[13px]">
        {conf.items.map((it) => (
          <li key={it.dish_id} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 text-ink">
              <span className="mr-1.5 tabular-nums text-ink-3">{it.quantity}×</span>
              {it.dish_name}
            </span>
            <span className="shrink-0 tabular-nums text-ink-2">{formatPaise(it.line_total_paise)}</span>
          </li>
        ))}
      </ul>

      <div className="perforation mx-4 mt-3" />

      <div className="flex items-baseline justify-between gap-3 px-4 pt-3">
        <span className="text-[13px] font-medium text-ink">
          Total{' '}
          <span className="font-normal text-ink-3">
            · <span className="tabular-nums">{conf.eta_minutes}</span> min ETA
          </span>
        </span>
        <span className="text-base font-semibold tabular-nums text-ink">{conf.total}</span>
      </div>
      <p className="mt-1.5 flex items-center gap-1.5 px-4 text-xs text-ink-3">
        <MapPin className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate">Deliver to: {conf.delivery_address.line}</span>
      </p>

      {conf.requires_reconfirm && (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-lg bg-saffron-tint px-3 py-2 text-xs text-[#9a3412]">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-saffron" />
          High-value order (&gt;₹2,000): requires double confirmation.
        </div>
      )}

      <div className="p-4 pt-3.5">
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="btn-primary w-full rounded-xl px-4 py-2.5 text-[13px] font-semibold"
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
    fetchHealth()
      .then((d) => d && setHealth(d))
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

  const handleClearCart = () => {
    if (!token) return;
    clearCartApi(token)
      .then((c) => setCart(c.cart))
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Failed to clear cart'));
  };

  const handleCancelOrder = (orderId: string) => {
    if (!token) return;
    cancelOrderApi(token, orderId)
      .then((r) => {
        setActiveOrder(r.order);
        setOrders((prev) => prev.map((o) => (o.id === r.order.id ? r.order : o)));
      })
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Failed to cancel order'));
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

  // -------------------------------------------------------------------------
  // Sign-in
  // -------------------------------------------------------------------------

  if (!token) {
    return (
      <div className="relative flex min-h-screen items-center justify-center px-4 py-10 text-ink">
        <AmbientCanvas />
        <div className="relative z-10 w-full max-w-[420px]">
          <div className="rise-stagger surface-frost rounded-[24px] p-7 shadow-lift sm:p-8">
            <div className="flex items-center gap-3">
              <BrandMark size={36} />
              <div className="min-w-0">
                <h1 className="text-[17px] leading-tight">
                  <Wordmark />
                </h1>
                <p className="mt-0.5 text-xs text-ink-3">
                  AI Food Ordering over MCP
                  {health?.restaurants ? (
                    <>
                      {' · '}
                      <span className="tabular-nums">{health.restaurants}</span> restaurants
                    </>
                  ) : null}
                </p>
              </div>
            </div>

            <div className="mt-7">
              <h2 className="font-serif text-[28px] leading-[1.15] tracking-[-0.01em] text-ink">
                Good food,
                <br />
                ordered for you.
              </h2>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2">
                Tell Genie what you're craving. It respects your diet, allergens and budget — and always asks before
                placing an order.
              </p>
            </div>

            <div
              role="group"
              aria-label="Sign-in method"
              className="mt-6 grid grid-cols-3 gap-1 rounded-xl bg-well p-1 text-[12.5px] font-medium"
            >
              {(['quick', 'login', 'signup'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={authTab === t}
                  onClick={() => setAuthTab(t)}
                  className={`rounded-[9px] py-1.5 capitalize transition-all duration-200 ${
                    authTab === t
                      ? 'bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06),0_1px_1px_rgba(0,0,0,0.04)]'
                      : 'text-ink-3 hover:text-ink'
                  }`}
                >
                  {t === 'quick' ? 'Quick Profile' : t}
                </button>
              ))}
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-allergen/15 bg-allergen-tint px-3 py-2.5 text-xs text-allergen"
              >
                <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleAuth} className="mt-5 space-y-4 text-sm">
              {authTab !== 'quick' && (
                <div className="space-y-2.5">
                  {authTab === 'signup' && (
                    <input
                      aria-label="Display name"
                      autoComplete="name"
                      className="field"
                      placeholder="Display Name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                    />
                  )}
                  <input
                    type="email"
                    required
                    aria-label="Email"
                    autoComplete="email"
                    className="field"
                    placeholder="Email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <input
                    type="password"
                    required
                    aria-label="Password"
                    autoComplete={authTab === 'signup' ? 'new-password' : 'current-password'}
                    className="field"
                    placeholder="Password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              )}

              {authTab !== 'login' && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="auth-city" className="field-label">
                        City
                      </label>
                      <select
                        id="auth-city"
                        className="field mt-1.5"
                        value={quickCity}
                        onChange={(e) => setQuickCity(e.target.value)}
                      >
                        {CITIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="auth-diet" className="field-label">
                        Diet
                      </label>
                      <select
                        id="auth-diet"
                        className="field mt-1.5"
                        value={quickDiet}
                        onChange={(e) => setQuickDiet(e.target.value as typeof quickDiet)}
                      >
                        <option value="veg">Veg</option>
                        <option value="jain">Jain</option>
                        <option value="eggetarian">Eggetarian</option>
                        <option value="nonveg">Non-Veg</option>
                      </select>
                    </div>
                  </div>

                  <div role="group" aria-labelledby="auth-allergens">
                    <span id="auth-allergens" className="field-label">
                      Allergens to avoid
                    </span>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ALLERGENS.map((a) => {
                        const active = quickAllergens.includes(a);
                        return (
                          <button
                            key={a}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setQuickAllergens((prev) => (active ? prev.filter((x) => x !== a) : [...prev, a]))
                            }
                            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition duration-150 active:scale-95 ${
                              active
                                ? 'border-allergen/25 bg-allergen-tint text-allergen'
                                : 'border-line-strong bg-white text-ink-2 hover:border-black/20 hover:text-ink'
                            }`}
                          >
                            {active && <X className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />}
                            {a.replace('_', ' ')}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {authTab === 'quick' && (
                    <div>
                      <label htmlFor="auth-budget" className="field-label">
                        Default Budget (₹)
                      </label>
                      <div className="relative mt-1.5">
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
                        >
                          ₹
                        </span>
                        <input
                          id="auth-budget"
                          type="number"
                          inputMode="numeric"
                          className="field pl-7 tabular-nums"
                          value={quickBudget}
                          onChange={(e) => setQuickBudget(Number(e.target.value))}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              <button type="submit" className="btn-primary w-full rounded-xl py-3 text-[14px] font-semibold">
                {authTab === 'quick' ? 'Start Ordering with Genie' : authTab === 'login' ? 'Log In' : 'Create Account'}
              </button>
            </form>
          </div>

          <p className="mt-5 text-center text-[11.5px] text-ink-3">
            Every action Genie takes is a traceable MCP tool call.
          </p>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Ordering workspace
  // -------------------------------------------------------------------------

  return (
    <div className="relative flex h-screen flex-col text-ink lg:grid lg:grid-cols-[290px_minmax(0,1fr)_350px] lg:grid-rows-1 lg:overflow-hidden">
      <AmbientCanvas />

      {/* Left Sidebar: Profile & Orders */}
      <aside className="panel relative z-10 flex min-h-0 min-w-0 flex-col border-b border-line p-4 lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-2 pl-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark size={30} />
            <span className="truncate text-[15px]">
              <Wordmark />
            </span>
          </div>
          <button
            type="button"
            title="Sign out"
            aria-label="Sign out"
            onClick={() => {
              localStorage.removeItem('twiggy_token');
              setToken(null);
              setUser(null);
              setMessages([]);
            }}
            className="rounded-lg p-2 text-ink-3 transition hover:bg-black/[0.04] hover:text-ink active:scale-95"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>

        {user && (
          <div className="surface mt-5 rounded-2xl p-3.5">
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-saffron-tint text-[13px] font-semibold text-saffron-deep"
              >
                {initialsOf(user.display_name)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">{user.display_name}</p>
                <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-3">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate" title={`${user.city} · ${user.address.line}`}>
                    {user.city} · {user.address.line}
                  </span>
                </p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11.5px] font-medium">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ${
                  user.diet === 'veg' || user.diet === 'jain' ? 'bg-herb-tint text-herb' : 'bg-well text-ink-2'
                }`}
              >
                <VegMark type={dietToVegType(user.diet)} />
                {DIET_LABEL[user.diet]}
              </span>
              {user.allergens.map((a) => (
                <span key={a} className="rounded-full bg-allergen-tint px-2.5 py-1 text-allergen">
                  no {a.replace('_', ' ')}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="mt-6 min-h-0 flex-1 overflow-y-auto">
          <h2 className="pl-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Recent Orders</h2>
          <div className="mt-2.5 space-y-2">
            {orders.length === 0 && <p className="pl-1 text-xs text-ink-3">No orders yet.</p>}
            {orders.map((o) => {
              const selected = activeOrder?.id === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveOrder(o)}
                  className={`w-full rounded-xl border p-3 text-left text-xs transition duration-200 active:scale-[0.99] ${
                    selected
                      ? 'border-saffron/30 bg-white shadow-card ring-1 ring-saffron/15'
                      : 'border-line bg-white/60 hover:bg-white hover:shadow-card'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold text-ink">{o.restaurant.name}</span>
                    <span className="shrink-0 font-semibold tabular-nums text-ink">{o.total}</span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[10.5px] text-ink-3">{o.id.slice(0, 12)}…</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${orderStatusTone(o.status)}`}
                    >
                      {orderStatusLabel(o.status)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Center: Streaming Genie Chat */}
      <main className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-white/55 px-5 py-3 backdrop-blur-xl">
          <div className="flex min-w-0 items-center gap-2 text-xs text-ink-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-herb" />
            <span className="truncate">Code-enforced diet, allergen, confirmation &amp; prompt-injection guardrails</span>
          </div>
          <div
            className="flex items-center gap-2 rounded-full border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-ink-2 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
            title={health?.llm ? 'LLM provider · model (live from /health)' : 'Genie engine status'}
          >
            <span aria-hidden="true" className={`live-dot ${health ? '' : 'live-dot--idle'}`} />
            {health?.llm ? (
              <span className="font-mono text-[10.5px]">{`${health.llm.provider} · ${health.llm.model}`}</span>
            ) : (
              <span>MCP Engine Active</span>
            )}
          </div>
        </header>

        {errorMsg && (
          <div className="mx-auto mt-3 w-full max-w-3xl px-5">
            <div
              role="alert"
              className="animate-rise flex items-start gap-2.5 rounded-xl border border-allergen/15 bg-allergen-tint px-3.5 py-2.5 text-xs text-allergen"
            >
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{errorMsg}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setErrorMsg(null)}
                className="-m-1 rounded-md p-1 text-allergen/70 transition hover:bg-allergen/10 hover:text-allergen"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl space-y-5 px-5 py-6">
            {messages.length === 0 && (
              <div className="rise-stagger mx-auto mt-8 max-w-xl text-center sm:mt-14">
                <div className="flex justify-center">
                  <BrandMark size={48} />
                </div>
                <h2 className="mt-6 font-serif text-[30px] leading-tight tracking-[-0.01em] text-ink">
                  What are you craving today?
                </h2>
                <p className="mx-auto mt-2 max-w-md text-[13.5px] leading-relaxed text-ink-2">
                  Ask Genie to order for you — in plain English or Hinglish, with multi-turn edits. Every MCP tool
                  call is traced live.
                </p>
                <div className="mt-7 grid gap-2 text-left sm:grid-cols-2">
                  {QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp}
                      type="button"
                      onClick={() => handleSend(qp)}
                      className="surface group flex items-start justify-between gap-3 rounded-xl px-3.5 py-3 text-[13px] leading-snug text-ink-2 transition duration-200 hover:-translate-y-px hover:border-saffron/30 hover:text-ink hover:shadow-lift active:translate-y-0 active:scale-[0.99]"
                    >
                      <span className="min-w-0">{qp}</span>
                      <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-4 transition group-hover:text-saffron" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => {
              const lastTool = m.toolCalls?.[m.toolCalls.length - 1];
              const thinkingLabel = lastTool ? `Running ${lastTool.name}…` : 'Genie is thinking via MCP…';
              const isUser = m.role === 'user';
              return (
                <div
                  key={m.id}
                  className={`animate-rise flex min-w-0 gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && <BrandMark size={26} className="mt-0.5" />}
                  <div
                    className={`min-w-0 max-w-[85%] rounded-2xl px-4 py-3 text-[14px] leading-relaxed [overflow-wrap:anywhere] ${
                      isUser
                        ? 'rounded-tr-md bg-saffron text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_1px_2px_rgba(194,65,12,0.25)]'
                        : 'surface rounded-tl-md text-ink'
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
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="px-5 pb-4 pt-2"
        >
          <div className="mx-auto w-full max-w-3xl">
            <div className="flex items-center gap-1.5 rounded-2xl border border-line bg-white p-1.5 pl-2 shadow-card transition duration-200 focus-within:border-saffron/40 focus-within:shadow-[0_0_0_4px_rgba(234,88,12,0.10),0_12px_32px_-12px_rgba(0,0,0,0.08)]">
              <button
                type="button"
                onClick={handleVoiceInput}
                title="Voice input"
                aria-label="Voice input"
                aria-pressed={listening}
                className={`rounded-xl p-2 transition active:scale-95 ${
                  listening ? 'bg-allergen-tint text-allergen' : 'text-ink-3 hover:bg-black/[0.04] hover:text-ink'
                }`}
              >
                {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
              <input
                aria-label="Message Genie"
                className="min-w-0 flex-1 bg-transparent px-1 py-2 text-[14px] text-ink outline-none placeholder:text-ink-4"
                placeholder="Ask Genie (e.g. 'spicy veg under 300 in 30 min, no peanuts')…"
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
              <button
                type="submit"
                aria-label="Send message"
                disabled={sending || !input.trim()}
                className="btn-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2.25} />
              </button>
            </div>
            <p className="mt-2 text-center text-[11px] text-ink-3">
              Genie never places an order without your confirmation.
            </p>
          </div>
        </form>
      </main>

      {/* Right Sidebar: Live Cart & Order Tracker */}
      <aside className="panel relative z-10 flex min-h-0 min-w-0 flex-col border-t border-line p-4 lg:overflow-y-auto lg:border-l lg:border-t-0">
        <div className="flex items-center justify-between pl-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
            <ShoppingBag className="h-4 w-4 text-ink-2" />
            Live Cart
            {cart && cart.item_count > 0 && (
              <span
                aria-label={`${cart.item_count} items`}
                className="rounded-full bg-saffron-tint px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-saffron-deep"
              >
                {cart.item_count}
              </span>
            )}
          </h2>
          {cart && cart.items.length > 0 && (
            <button
              type="button"
              onClick={handleClearCart}
              className="rounded-md px-1.5 py-0.5 text-xs font-medium text-ink-3 transition hover:bg-allergen-tint hover:text-allergen"
            >
              Clear
            </button>
          )}
        </div>

        <div className="surface mt-3 rounded-2xl p-4 text-xs">
          {!cart || cart.items.length === 0 ? (
            <div className="flex flex-col items-center py-5 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-well text-ink-3">
                <ShoppingBag className="h-[18px] w-[18px]" />
              </span>
              <p className="mt-3 max-w-[210px] text-[12.5px] leading-relaxed text-ink-3">
                Your cart is empty. Ask Genie to find a dish!
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-semibold text-ink">{cart.restaurant?.name}</span>
                {cart.restaurant && <span className="shrink-0 text-[11px] text-ink-3">{cart.restaurant.city}</span>}
              </div>
              <ul className="mt-3 divide-y divide-line">
                {cart.items.map((it) => (
                  <li key={it.dish_id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <VegMark type={it.veg_type} className="mt-[3px]" />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-ink" title={it.name}>
                          {it.name}
                        </div>
                        <div className="mt-0.5 tabular-nums text-ink-3">{formatPaise(it.line_total_paise)}</div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <div className="flex items-center rounded-lg border border-line bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                        <button
                          type="button"
                          aria-label={`Decrease ${it.name}`}
                          onClick={() => handleCartQty(it.dish_id, it.quantity - 1)}
                          className="rounded-l-lg p-1.5 text-ink-2 transition hover:bg-black/[0.04] hover:text-ink active:scale-90"
                        >
                          <Minus className="h-3 w-3" strokeWidth={2.5} />
                        </button>
                        <span className="w-6 overflow-hidden text-center text-[12.5px] font-semibold tabular-nums text-ink">
                          <span key={it.quantity} className="qty-tick">
                            {it.quantity}
                          </span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase ${it.name}`}
                          onClick={() => handleCartQty(it.dish_id, it.quantity + 1)}
                          className="rounded-r-lg p-1.5 text-ink-2 transition hover:bg-black/[0.04] hover:text-ink active:scale-90"
                        >
                          <Plus className="h-3 w-3" strokeWidth={2.5} />
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${it.name}`}
                        onClick={() => handleCartQty(it.dish_id, 0)}
                        className="rounded-lg p-1.5 text-ink-4 transition hover:bg-allergen-tint hover:text-allergen"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="perforation mt-3.5" />
              <div className="flex items-baseline justify-between pt-3">
                <span className="text-[13px] font-medium text-ink-2">Subtotal</span>
                <span className="text-[15px] font-semibold tabular-nums text-ink">{cart.subtotal}</span>
              </div>
            </>
          )}
        </div>

        {/* Live Order Tracker */}
        {activeOrder && (
          <div className="surface animate-rise mt-5 rounded-2xl p-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                <Clock className="h-4 w-4 text-ink-2" />
                Live Order Tracker
              </span>
              <span className="truncate font-mono text-[10.5px] text-ink-3">{activeOrder.id.slice(0, 10)}</span>
            </div>
            <p className="mt-1 truncate text-ink-3">
              {activeOrder.restaurant.name} · <span className="tabular-nums">{activeOrder.total}</span>
            </p>

            {activeOrder.status === 'CANCELLED' ? (
              <div className="mt-3.5 flex items-center gap-2 rounded-xl bg-allergen-tint px-3 py-2.5 text-[12.5px] font-medium text-allergen">
                <XCircle className="h-4 w-4 shrink-0" />
                Order Cancelled
              </div>
            ) : (
              <OrderProgress status={activeOrder.status} etaMinutes={activeOrder.eta_minutes} />
            )}

            {(activeOrder.status === 'PLACED' || activeOrder.status === 'ACCEPTED') && (
              <button
                type="button"
                onClick={() => handleCancelOrder(activeOrder.id)}
                className="mt-3.5 w-full rounded-xl border border-allergen/20 bg-white py-2 text-[12.5px] font-medium text-allergen transition hover:bg-allergen-tint active:scale-[0.98]"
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
