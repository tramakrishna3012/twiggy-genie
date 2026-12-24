/**
 * Order SSE stream (SYSTEM_DESIGN.md §6.4): GET /v1/orders/:id/stream (alias /events).
 * 1. Check ownership (404 otherwise).  2. Subscribe first and buffer live events.
 * 3. Replay order_events after Last-Event-ID.  4. Flush the buffer, dropping ids already sent.
 * 5. After DELIVERED or CANCELLED send `event: end` and close. Heartbeat every 15 s.
 */
import { TERMINAL_STATUSES, type OrderBusEvent } from '@twiggy/shared';
import type { RequestHandler } from 'express';
import type { ServiceContext } from '../context.js';
import { authOf } from '../services/auth.js';
import { getOwnedOrderRow, listOrderEvents, toBusEvent } from '../services/orders.js';

const HEARTBEAT_MS = 15_000;

export function orderStream(ctx: ServiceContext): RequestHandler {
  return (req, res) => {
    const { userId } = authOf(res);
    const order = getOwnedOrderRow(ctx, userId, req.params.id); // throws 404 before headers are sent
    const header = req.get('last-event-id') ?? (typeof req.query.last_event_id === 'string' ? req.query.last_event_id : undefined);
    const lastEventId = Math.max(0, Number.parseInt(header ?? '0', 10) || 0);

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('retry: 3000\n\n');

    let lastSent = lastEventId;
    let closed = false;
    let replaying = true;
    const buffer: OrderBusEvent[] = [];
    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe: () => void = () => {};

    const cleanup = () => {
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe();
    };
    const end = () => {
      if (closed) return;
      closed = true;
      res.write('event: end\ndata: {}\n\n');
      cleanup();
      res.end();
    };
    const send = (ev: OrderBusEvent) => {
      if (closed || ev.id <= lastSent) return;
      lastSent = ev.id;
      res.write(`id: ${ev.id}\nevent: status\ndata: ${JSON.stringify(ev)}\n\n`);
      if (TERMINAL_STATUSES.includes(ev.to)) end();
    };

    unsubscribe = ctx.bus.subscribe(order.id, (ev) => (replaying ? buffer.push(ev) : send(ev)));
    res.on('close', () => {
      closed = true;
      cleanup();
    });

    for (const row of listOrderEvents(ctx, order.id, lastEventId)) send(toBusEvent(row));
    replaying = false;
    for (const ev of buffer.sort((a, b) => a.id - b.id)) send(ev);
    if (closed) return;

    // Client resumed after the terminal event: nothing more will ever arrive.
    const current = getOwnedOrderRow(ctx, userId, order.id);
    if (TERMINAL_STATUSES.includes(current.status)) {
      end();
      return;
    }
    heartbeat = setInterval(() => {
      if (!closed) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    heartbeat.unref();
  };
}
