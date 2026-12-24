/** Row shapes as stored in SQLite (booleans are 0/1, money is paise, time is epoch ms). */
import type { City, Diet, OrderActor, OrderStatus, SessionClient, VegType } from '@twiggy/shared';

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  diet: Diet;
  allergens_json: string;
  allergen_mask: number;
  city: City;
  address_line: string;
  address_lat: number;
  address_lng: number;
  created_at: number;
  updated_at: number;
  budget_paise: number | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token_hash: Buffer;
  client: SessionClient;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: 0 | 1;
  price_band: number;
  opens_min: number;
  closes_min: number;
  updated_at: number;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: 0 | 1;
  spice_level: number;
  allergens_json: string;
  allergen_mask: number;
  price_paise: number;
  prep_minutes: number;
  rating: number;
  is_available: 0 | 1;
}

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

/** cart_items joined with the current dish row. */
export interface CartLineRow {
  dish_id: string;
  quantity: number;
  stored_unit_price_paise: number;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: 0 | 1;
  spice_level: number;
  allergens_json: string;
  allergen_mask: number;
  price_paise: number;
  prep_minutes: number;
  is_available: 0 | 1;
}

export type ConfirmationStatus = 'PENDING' | 'CONSUMED' | 'EXPIRED' | 'SUPERSEDED';

export interface ConfirmationRow {
  id: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  restaurant_id: string;
  items_json: string;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  distance_km: number;
  delivery_address_line: string;
  delivery_lat: number;
  delivery_lng: number;
  requires_high_value_ack: 0 | 1;
  high_value_challenged_at: number | null;
  high_value_ack_at: number | null;
  status: ConfirmationStatus;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  status: OrderStatus;
  last_actor: OrderActor;
  subtotal_paise: number;
  delivery_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  delivery_address_line: string;
  delivery_lat: number;
  delivery_lng: number;
  placed_at: number;
  promised_at: number;
  next_transition_at: number | null;
  updated_at: number;
  delivered_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string | null;
}

export interface OrderItemRow {
  order_id: string;
  line_no: number;
  restaurant_id: string;
  dish_id: string;
  dish_name: string;
  veg_type: VegType;
  unit_price_paise: number;
  quantity: number;
  line_total_paise: number;
}

export interface OrderEventRow {
  id: number;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  actor: OrderActor;
  created_at: number;
}
