export interface UserProfile {
  id: string;
  email: string;
  display_name: string;
  diet: 'veg' | 'jain' | 'egg' | 'nonveg';
  allergens: string[];
  city: string;
  address: { line: string; lat: number; lng: number };
  budget_paise: number | null;
}

export interface CartItem {
  dish_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  allergens: string[];
  quantity: number;
  unit_price_paise: number;
  line_total_paise: number;
  prep_minutes: number;
}

export interface CartView {
  cart_id: string | null;
  version: number;
  restaurant: { id: string; name: string; city: string; is_open: boolean } | null;
  items: CartItem[];
  line_count: number;
  item_count: number;
  subtotal_paise: number;
  subtotal: string;
}

export interface ConfirmationView {
  confirmation_id: string;
  restaurant: { id: string; name: string };
  items: Array<{ dish_id: string; dish_name: string; quantity: number; line_total_paise: number }>;
  total_paise: number;
  total: string;
  eta_minutes: number;
  delivery_address: { line: string };
  requires_reconfirm: boolean;
}

export interface OrderView {
  id: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  restaurant: { id: string; name: string };
  items: Array<{ dish_id: string; dish_name: string; quantity: number; line_total_paise: number }>;
  total_paise: number;
  total: string;
  eta_minutes: number;
  created_at: number;
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export interface HealthInfo {
  status: string;
  service?: string;
  genie_mode?: 'llm' | 'deterministic';
  llm?: { provider: string; model: string } | null;
  simulator_running?: boolean;
  restaurants?: number;
  dishes?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolTraceEntry[];
  confirmation?: ConfirmationView;
  streaming?: boolean;
}
