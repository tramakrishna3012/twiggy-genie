/** Open-hours helpers. Windows such as "18:00-02:00" wrap past midnight. */
import { IST_OFFSET_MINUTES } from './constants.js';

export interface OpenWindow {
  opensMin: number;
  closesMin: number;
}

const HOURS_RE = /^([0-2]\d):([0-5]\d)-([0-2]\d):([0-5]\d)$/;

export function parseOpenHours(openHours: string): OpenWindow {
  const m = HOURS_RE.exec(openHours);
  if (!m) throw new RangeError(`Invalid open_hours: ${openHours}`);
  const [, oh, om, ch, cm] = m;
  return { opensMin: Number(oh) * 60 + Number(om), closesMin: Number(ch) * 60 + Number(cm) };
}

/** True if minuteOfDay (0–1439) falls inside the window, handling the midnight wrap. */
export function isOpenAtMinute(openHours: string, minuteOfDay: number): boolean {
  const { opensMin, closesMin } = parseOpenHours(openHours);
  if (opensMin === closesMin) return true; // 24h
  if (opensMin < closesMin) return minuteOfDay >= opensMin && minuteOfDay < closesMin;
  return minuteOfDay >= opensMin || minuteOfDay < closesMin;
}

/** Minute of the day for an epoch-ms timestamp at a fixed UTC offset (IST by default). */
export function minuteOfDay(epochMs: number, utcOffsetMinutes: number = IST_OFFSET_MINUTES): number {
  const totalMinutes = Math.floor(epochMs / 60_000) + utcOffsetMinutes;
  return ((totalMinutes % 1440) + 1440) % 1440;
}

export function isOpenAt(openHours: string, epochMs: number, utcOffsetMinutes: number = IST_OFFSET_MINUTES): boolean {
  return isOpenAtMinute(openHours, minuteOfDay(epochMs, utcOffsetMinutes));
}
