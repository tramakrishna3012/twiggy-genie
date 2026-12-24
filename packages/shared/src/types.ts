/** API-facing view types shared by the Commerce API, MCP server and web app. Money is integer paise. */
import type { Allergen } from './allergens.js';
import type { City, OrderActor, OrderStatus } from './constants.js';
import type { Diet, VegType } from './diet.js';

export interface DeliveryAddress {
  line: string;
  lat: number;
  lng: number;
}

export interface UserProfile {
  id: string;
  email: string;
  display_name: string;
  diet: Diet;
  allergens: Allergen[];
  allergen_mask: number;
  city: City;
  address: DeliveryAddress;
  budget_paise: number | null;
  created_at: number;
  updated_at: number;
}

export interface DishConflict {
  kind: 'diet' | 'allergen';
  message: string;
  allergens?: Allergen[];
}

export interface Orderability {
  is_open: boolean;
  orderable: boolean;
  /** Machine-readable reasons when not orderable: closed, outside_open_hours, other_city, too_far. */
  not_orderable_reasons: string[];
  distance_km: number;
  travel_minutes: number;
}

export interface RestaurantSummary extends Orderability {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  rating: number;
  price_band: number;
  open_hours: string;
  /** Fastest matching dish prep + travel. */
  eta_minutes: number;
  matching_dishes: number;
  min_price_paise: number;
  max_spice_level: number;
  description_untrusted: string;
  injection_suspected: boolean;
}

export interface MenuDish {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price_paise: number;
  price: string;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  is_available: boolean;
  diet_compatible: boolean;
  allergen_safe: boolean;
  compatible: boolean;
  conflicts: DishConflict[];
}

export interface CartLine {
  dish_id: string;
  name: string;
  veg_type: VegType;
  allergens: Allergen[];
  quantity: number;
  unit_price_paise: number;
  line_total_paise: number;
  prep_minutes: number;
}

export interface CartView {
  cart_id: string | null;
  version: number;
  restaurant: { id: string; name: string; city: City; is_open: boolean } | null;
  items: CartLine[];
  line_count: number;
  item_count: number;
  subtotal_paise: number;
  subtotal: string;
}

export interface ConfirmationLine {
  dish_id: string;
  dish_name: string;
  veg_type: VegType;
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

export interface ConfirmationView {
  confirmation_id: string;
  status: 'PENDING' | 'CONSUMED' | 'EXPIRED' | 'SUPERSEDED';
  restaurant: { id: string; name: string };
  items: ConfirmationLine[];
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  total: string;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  distance_km: number;
  delivery_address: { line: string };
  requires_reconfirm: boolean;
  requires_high_value_ack: boolean;
  high_value_threshold_paise: number;
  cart_version: number;
  snapshot_hash: string;
  created_at: number;
  expires_at: number;
  ttl_seconds: number;
  instructions_for_assistant: string;
}

export interface OrderEventView {
  id: number;
  from: OrderStatus | null;
  to: OrderStatus;
  actor: OrderActor;
  at: number;
}

export interface OrderLineView {
  line_no: number;
  dish_id: string;
  dish_name: string;
  veg_type: VegType;
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

export interface OrderView {
  id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string };
  confirmation_id: string;
  items: OrderLineView[];
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  total: string;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  delivery_address: { line: string };
  placed_at: number;
  promised_at: number;
  next_transition_at: number | null;
  delivered_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string | null;
  cancellable: boolean;
  timeline: OrderEventView[];
}

/** Payload published on the in-process EventBus and streamed over SSE. */
export interface OrderBusEvent {
  id: number;
  order_id: string;
  from: OrderStatus | null;
  to: OrderStatus;
  actor: OrderActor;
  at: number;
}
