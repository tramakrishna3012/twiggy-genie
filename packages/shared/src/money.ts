/** Integer-paise money helpers (₹1 = 100 paise). */
import { DEFAULT_DELIVERY_FEE_PAISE, DEFAULT_GST_PCT, HIGH_VALUE_THRESHOLD_PAISE } from './constants.js';

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) throw new RangeError('rupees must be finite');
  return Math.round(rupees * 100);
}

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** 34300 → "₹343", 39015 → "₹390.15", 219090 → "₹2,190.90". */
export function formatPaise(paise: number): string {
  const rupees = paise / 100;
  const text = Number.isInteger(rupees) ? inr.format(rupees) : rupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `₹${text}`;
}

export interface PricingOptions {
  deliveryFeePaise?: number;
  gstPct?: number;
}

export interface Totals {
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
}

/** total = subtotal + delivery_fee + round(subtotal × GST%). */
export function computeTotals(subtotalPaise: number, opts: PricingOptions = {}): Totals {
  if (!Number.isInteger(subtotalPaise) || subtotalPaise < 0) throw new RangeError('subtotalPaise must be a non-negative integer');
  const deliveryFee = opts.deliveryFeePaise ?? DEFAULT_DELIVERY_FEE_PAISE;
  const gstPct = opts.gstPct ?? DEFAULT_GST_PCT;
  const tax = Math.round((subtotalPaise * gstPct) / 100);
  return {
    subtotal_paise: subtotalPaise,
    delivery_fee_paise: deliveryFee,
    tax_paise: tax,
    total_paise: subtotalPaise + deliveryFee + tax,
  };
}

/** Strictly above ₹2,000 (mirrors the DB CHECK `requires_high_value_ack = (total_paise > 200000)`). */
export function isHighValue(totalPaise: number): boolean {
  return totalPaise > HIGH_VALUE_THRESHOLD_PAISE;
}
