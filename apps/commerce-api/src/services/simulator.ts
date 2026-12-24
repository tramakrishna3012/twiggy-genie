/**
 * In-process order lifecycle simulator and EventBus (SYSTEM_DESIGN.md §6, DB_DESIGN.md TX6).
 *
 *   PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 *
 * All scheduling state lives in `orders.next_transition_at`, so the simulator is durable: after a
 * restart the first ticks advance every overdue order one step per tick. Each transition is a
 * compare-and-set UPDATE in its own IMMEDIATE transaction; triggers validate it and append the
 * `order_events` row. Events are published to the bus only after COMMIT.
 */
import { EventEmitter } from 'node:events';
import { NEXT_ORDER_STATUS, type OrderBusEvent, type OrderStatus } from '@twiggy/shared';
import type { CommerceConfig } from '../config.js';
import type { ServiceContext } from '../context.js';
import { all, one, run } from '../db/statements.js';
import type { OrderEventRow } from '../db/types.js';
import { sweepExpiredConfirmations, toBusEvent } from './orders.js';

// ---------------------------------------------------------------------------
// EventBus: in-process pub/sub keyed by order id (SSE fan-out)
// ---------------------------------------------------------------------------

export type OrderListener = (event: OrderBusEvent) => void;

export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  /** Delivers to every subscriber; a throwing listener never breaks the publisher or other listeners. */
  publish(orderId: string, event: OrderBusEvent): void {
    for (const channel of [`order:${orderId}`, 'order:*']) {
      for (const listener of this.emitter.listeners(channel) as OrderListener[]) {
        try {
          listener(event);
        } catch (err) {
          console.error('[event-bus] listener failed', err);
        }
      }
    }
  }

  subscribe(orderId: string, listener: OrderListener): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }

  subscribeAll(listener: OrderListener): () => void {
    this.emitter.on('order:*', listener);
    return () => this.emitter.off('order:*', listener);
  }

  listenerCount(orderId: string): number {
    return this.emitter.listenerCount(`order:${orderId}`);
  }
}

// ---------------------------------------------------------------------------
// Dwell policy (§6.2)
// ---------------------------------------------------------------------------

type DwellConfig = Pick<CommerceConfig, 'simAcceptSeconds' | 'simKitchenStartSeconds' | 'simSecondsPerMinute'>;

/** Time spent in `status` before the next transition, in ms (minimum 1 s so every step is visible). */
export function dwellMs(status: OrderStatus, order: { prep_minutes: number; travel_minutes: number }, cfg: DwellConfig): number {
  let seconds: number;
  switch (status) {
    case 'PLACED':
      seconds = cfg.simAcceptSeconds;
      break;
    case 'ACCEPTED':
      seconds = cfg.simKitchenStartSeconds;
      break;
    case 'PREPARING':
      seconds = order.prep_minutes * cfg.simSecondsPerMinute;
      break;
    case 'OUT_FOR_DELIVERY':
      seconds = order.travel_minutes * cfg.simSecondsPerMinute;
      break;
    default:
      return 0;
  }
  return Math.max(1000, Math.round(seconds * 1000));
}

// ---------------------------------------------------------------------------
// Simulator
// ---------------------------------------------------------------------------

interface DueOrder {
  id: string;
  status: OrderStatus;
  prep_minutes: number;
  travel_minutes: number;
}

export class OrderSimulator {
  private timer: NodeJS.Timeout | undefined;
  private lastSweepAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly ctx: ServiceContext) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.safeTick(), this.ctx.config.simTickMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private safeTick(): void {
    try {
      this.tick();
    } catch (err) {
      console.error('[simulator] tick failed', err);
    }
  }

  /** Advances every due order by exactly one step. Returns the published events. */
  tick(now: number = this.ctx.clock()): OrderBusEvent[] {
    const due = all<DueOrder>(
      this.ctx.db,
      `SELECT id, status, prep_minutes, travel_minutes FROM orders
        WHERE next_transition_at IS NOT NULL AND next_transition_at <= ?
        ORDER BY next_transition_at LIMIT 200`,
      now,
    );
    const events: OrderBusEvent[] = [];
    for (const order of due) {
      const ev = this.advance(order, now, false);
      if (ev) events.push(ev);
    }
    if (now - this.lastSweepAt >= this.ctx.config.expirySweepMs) {
      sweepExpiredConfirmations(this.ctx, now);
      this.lastSweepAt = now;
    }
    return events;
  }

  /** Forces the next transition regardless of due time (dev/demo endpoint). Ownership is checked by the caller. */
  advanceOrder(orderId: string, now: number = this.ctx.clock()): OrderBusEvent | null {
    const order = one<DueOrder>(
      this.ctx.db,
      'SELECT id, status, prep_minutes, travel_minutes FROM orders WHERE id = ? AND next_transition_at IS NOT NULL',
      orderId,
    );
    return order ? this.advance(order, now, true) : null;
  }

  /** TX6: compare-and-set transition. `changes = 0` means someone else (cancel, another tick) won: skip. */
  private advance(order: DueOrder, now: number, force: boolean): OrderBusEvent | null {
    const to = NEXT_ORDER_STATUS[order.status];
    if (!to) return null;
    const next = to === 'DELIVERED' ? null : now + dwellMs(to, order, this.ctx.config);
    const row = this.ctx.db
      .transaction((): OrderEventRow | null => {
        const info = run(
          this.ctx.db,
          `UPDATE orders
              SET status = @to, last_actor = 'simulator', next_transition_at = @next, updated_at = MAX(@now, updated_at),
                  delivered_at = CASE WHEN @to = 'DELIVERED' THEN MAX(@now, updated_at) ELSE delivered_at END
            WHERE id = @id AND status = @from AND next_transition_at IS NOT NULL
              AND (@force = 1 OR next_transition_at <= @now)`,
          { to, next, now, id: order.id, from: order.status, force: force ? 1 : 0 },
        );
        if (info.changes === 0) return null;
        return one<OrderEventRow>(this.ctx.db, 'SELECT * FROM order_events WHERE order_id = ? AND to_status = ?', order.id, to) ?? null;
      })
      .immediate();
    if (!row) return null;
    const event = toBusEvent(row);
    this.ctx.bus.publish(order.id, event);
    return event;
  }
}
