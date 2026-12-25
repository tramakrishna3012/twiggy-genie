import type { McpSessionBridge, ToolTraceEntry } from './mcpBridge.js';

export interface ConversationState {
  pendingConfirmationId: string | null;
  pendingHighValueReconfirm: boolean;
  lastOrderId: string | null;
  lastRestaurantId: string | null;
  lastTotalPaise: number | null;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface DeterministicTurnCallbacks {
  onToolCall: (name: string, args: Record<string, unknown>) => void;
  onToolResult: (entry: ToolTraceEntry) => void;
}

const CUISINES = [
  'South Indian',
  'North Indian',
  'Biryani',
  'Chinese',
  'Street Food',
  'Desserts',
  'Seafood',
  'Healthy',
];

const ALLERGEN_KEYWORDS: Record<string, string[]> = {
  shellfish: ['prawn', 'prawns', 'shrimp', 'crab', 'lobster', 'shellfish', 'seafood'],
  peanut: ['peanut', 'peanuts', 'moongphali'],
  dairy: ['dairy', 'milk', 'paneer', 'cheese', 'butter', 'ghee', 'cream', 'curd', 'lassi'],
  egg: ['egg', 'eggs', 'omelette', 'anda', 'bhurji'],
  gluten: ['gluten', 'wheat', 'roti', 'naan', 'paratha', 'bread', 'pasta', 'noodles'],
  soy: ['soy', 'soya', 'tofu', 'soybean'],
  tree_nut: ['almond', 'cashew', 'walnut', 'pistachio', 'kaju', 'badam', 'nut'],
};

function parseQuantity(text: string): number {
  const lower = text.toLowerCase();
  const numMatch = /\b(\d+)\s*(?:x|plates?|bowls?|servings?|biryanis?|dosas?|items?|orders?)?\b/.exec(lower);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (n >= 1 && n <= 20) return n;
  }
  if (/\b(two|couple|do)\b/.test(lower)) return 2;
  if (/\b(three|teen)\b/.test(lower)) return 3;
  if (/\b(four|chaar)\b/.test(lower)) return 4;
  if (/\b(five|paanch)\b/.test(lower)) return 5;
  if (/\b(ten|das)\b/.test(lower)) return 10;
  return 1;
}

function extractConstraints(text: string) {
  const lower = text.toLowerCase();
  const budgetMatch = /(?:under|below|within|max|budget|rs\.?|₹)\s*(\d{2,5})/i.exec(text);
  const etaMatch = /(?:in|within|under|arrives?\s+in)\s*(\d{1,3})\s*(?:min|mins|minutes)/i.exec(text);

  const spicy = /\b(spicy|teekha|hot|mirchi)\b/i.test(lower);
  const mild = /\b(mild|less\s+spicy|not\s+spicy|light|kam\s+teekha)\b/i.test(lower);

  let cuisine: string | undefined;
  for (const c of CUISINES) {
    if (lower.includes(c.toLowerCase())) {
      cuisine = c;
      break;
    }
  }
  if (!cuisine && /\bbiryani\b/i.test(lower)) cuisine = 'Biryani';
  if (!cuisine && /\bdosa|idli|vada|uttapam\b/i.test(lower)) cuisine = 'South Indian';
  if (!cuisine && /\bdessert|sweet|gulab|kheer|ice cream|cake\b/i.test(lower)) cuisine = 'Desserts';
  if (!cuisine && /\bsalad|bowl|healthy|light\b/i.test(lower)) cuisine = 'Healthy';
  if (!cuisine && /\bchaat|samosa|pav\b/i.test(lower)) cuisine = 'Street Food';

  return {
    maxTotal: budgetMatch ? Number(budgetMatch[1]) : undefined,
    maxEta: etaMatch ? Number(etaMatch[1]) : undefined,
    minSpice: spicy ? 3 : undefined,
    maxSpice: mild ? 2 : undefined,
    cuisine,
    quantity: parseQuantity(text),
  };
}

function isConfirmIntent(text: string): boolean {
  return /^(yes|yep|yeah|ok|okay|sure|confirm|confirmed|place\s*(the\s*)?order|go\s*ahead|do\s*it|haan|ha|kar\s*do)\b[!.]*$/i.test(
    text.trim(),
  );
}

function isAmbiguous(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (clean.split(/\s+/).length <= 3 && /\b(something|anything|food|eat|hungry|nice|good)\b/.test(clean)) {
    return true;
  }
  return false;
}

export async function runDeterministicTurn(
  bridge: McpSessionBridge,
  state: ConversationState,
  userMessage: string,
  cb: DeterministicTurnCallbacks,
): Promise<{
  reply: string;
  confirmation?: unknown;
  order?: unknown;
  cartUpdated: boolean;
}> {
  const exec = async (name: string, args: Record<string, unknown>) => {
    cb.onToolCall(name, args);
    const trace = await bridge.callTool(name, args);
    cb.onToolResult(trace);
    return trace;
  };

  let cartUpdated = false;
  const lower = userMessage.toLowerCase().trim();

  // 1. Explicit confirmation of pending preview
  if (isConfirmIntent(userMessage) && state.pendingConfirmationId) {
    const placeRes = await exec('place_order', {
      confirmation_id: state.pendingConfirmationId,
      ...(state.pendingHighValueReconfirm ? { high_value_confirmed: true } : {}),
    });

    if (placeRes.isError) {
      const err = placeRes.result as { error?: string; message?: string };
      if (err?.error === 'HIGH_VALUE_RECONFIRM_REQUIRED') {
        state.pendingHighValueReconfirm = true;
        const totalStr = state.lastTotalPaise ? `₹${(state.lastTotalPaise / 100).toFixed(0)}` : 'over ₹2,000';
        return {
          reply: `This order totals ${totalStr} (above ₹2,000). Please reply **"yes"** again to confirm placing this high-value order.`,
          cartUpdated: false,
        };
      }
      state.pendingConfirmationId = null;
      state.pendingHighValueReconfirm = false;
      return {
        reply: `Could not place order: ${err?.message ?? 'Unknown error'}. Let me know if you want to try another dish.`,
        cartUpdated: false,
      };
    }

    const placed = placeRes.result as { order: { id: string; status: string; eta_minutes: number; total: string } };
    state.pendingConfirmationId = null;
    state.pendingHighValueReconfirm = false;
    state.lastOrderId = placed.order.id;
    return {
      reply: `Order **${placed.order.id}** is **${placed.order.status}**! Total: ${placed.order.total}, estimated delivery in ${placed.order.eta_minutes} minutes.`,
      order: placed.order,
      cartUpdated: true,
    };
  }

  // 2. Track order
  if (/\b(track|status|where is)\b.*\border\b/i.test(lower) && state.lastOrderId) {
    const tr = await exec('track_order', { order_id: state.lastOrderId });
    const data = tr.result as { order?: { id: string; status: string; eta_minutes: number } };
    if (data?.order) {
      return {
        reply: `Order **${data.order.id}** is currently **${data.order.status}** (ETA ~${data.order.eta_minutes} min).`,
        order: data.order,
        cartUpdated: false,
      };
    }
  }

  // 3. Cancel order
  if (/\bcancel\b.*\border\b/i.test(lower) && state.lastOrderId) {
    const cr = await exec('cancel_order', { order_id: state.lastOrderId, reason: 'User requested cancellation' });
    if (cr.isError) {
      const err = cr.result as { message?: string };
      return { reply: `Unable to cancel order: ${err?.message ?? 'Already in preparation or delivered'}.`, cartUpdated: false };
    }
    const data = cr.result as { order: { id: string; status: string } };
    return {
      reply: `Order **${data.order.id}** has been **${data.order.status}**.`,
      order: data.order,
      cartUpdated: false,
    };
  }

  // 3b. Preference memory ("my usual", "same as last time", "reorder")
  if (/\b(usual|same as last|last time|reorder|order again)\b/i.test(lower)) {
    const histTrace = await exec('get_order_history', { limit: 10 });
    const hist = histTrace.result as {
      usual: {
        restaurant: { id: string; name: string };
        items: Array<{ dish_id: string; dish_name: string; quantity: number }>;
      } | null;
    };
    if (!hist?.usual || hist.usual.items.length === 0) {
      return {
        reply: `You don't have any past orders yet, so I don't know your usual! What cuisine or dish would you like to try today?`,
        cartUpdated: false,
      };
    }

    await exec('clear_cart', {});
    for (const item of hist.usual.items) {
      const addRes = await exec('add_to_cart', { dish_id: item.dish_id, quantity: item.quantity });
      if (addRes.isError) {
        const err = addRes.result as { message?: string };
        return {
          reply: `Your usual from **${hist.usual.restaurant.name}** couldn't be added right now (${err?.message ?? 'unavailable or restricted'}). Would you like me to find a similar safe option?`,
          cartUpdated: false,
        };
      }
    }
    cartUpdated = true;
    const prev = await exec('preview_order', {});
    const conf = (
      prev.result as {
        confirmation: {
          confirmation_id: string;
          total: string;
          total_paise: number;
          eta_minutes: number;
          delivery_address: { line: string };
        };
      }
    ).confirmation;
    state.pendingConfirmationId = conf.confirmation_id;
    state.pendingHighValueReconfirm = false;
    state.lastTotalPaise = conf.total_paise;
    const summary = hist.usual.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(', ');
    return {
      reply: `Your usual from **${hist.usual.restaurant.name}** (${summary})?\n\n- **Total:** ${conf.total}\n- **ETA:** ${conf.eta_minutes} minutes\n- **Delivery to:** ${conf.delivery_address.line}\n\nReply **"yes"** to confirm and place this order.`,
      confirmation: conf,
      cartUpdated: true,
    };
  }

  // 4. Load user profile & current cart
  const profileTrace = await exec('get_profile', {});
  const profile = (profileTrace.result as {
    user: { diet: string; allergens: string[]; city: string; address: { line: string }; budget_paise: number | null };
  }).user;

  const cartTrace = await exec('view_cart', {});
  const cart = (cartTrace.result as {
    cart: { items: Array<{ dish_id: string; name: string; quantity: number }>; restaurant: { id: string; name: string } | null };
  }).cart;

  // 5. Multi-turn cart edits ("make it two", "swap ... for less spicy")
  if (/\b(make it|change quantity|qty)\b/i.test(lower)) {
    if (!cart.items.length) {
      return {
        reply: `Your cart is currently empty. Which dish or cuisine would you like to order in ${profile.city}?`,
        cartUpdated: false,
      };
    }
    const qty = parseQuantity(userMessage);
    const target = cart.items[0];
    await exec('update_cart_item', { dish_id: target.dish_id, quantity: qty });
    cartUpdated = true;
    const prev = await exec('preview_order', {});
    const conf = (prev.result as { confirmation: { confirmation_id: string; total: string; total_paise: number; eta_minutes: number; requires_reconfirm: boolean; restaurant: { name: string } } }).confirmation;
    state.pendingConfirmationId = conf.confirmation_id;
    state.pendingHighValueReconfirm = false;
    state.lastTotalPaise = conf.total_paise;
    return {
      reply: `Updated **${target.name}** to quantity **${qty}** from **${conf.restaurant.name}**. Total is **${conf.total}** (ETA ${conf.eta_minutes} min). Should I place this order? Reply **"yes"** to confirm.`,
      confirmation: conf,
      cartUpdated,
    };
  }

  if (/\b(swap|replace|less spicy|milder)\b/i.test(lower) && cart.restaurant) {
    const menuTrace = await exec('get_menu', {
      restaurant_id: cart.restaurant.id,
      max_spice_level: 2,
      compatible_only: true,
    });
    const dishes = (menuTrace.result as { dishes: Array<{ id: string; name: string; price: string; spice_level: number }> }).dishes;
    if (dishes.length > 0) {
      const replacement = dishes[0];
      if (cart.items[0]) {
        await exec('remove_from_cart', { dish_id: cart.items[0].dish_id });
      }
      await exec('add_to_cart', { dish_id: replacement.id, quantity: 1 });
      cartUpdated = true;
      const prev = await exec('preview_order', {});
      const conf = (prev.result as { confirmation: { confirmation_id: string; total: string; total_paise: number; eta_minutes: number } }).confirmation;
      state.pendingConfirmationId = conf.confirmation_id;
      state.pendingHighValueReconfirm = false;
      state.lastTotalPaise = conf.total_paise;
      return {
        reply: `Swapped to milder **${replacement.name}** (spice ${replacement.spice_level}/5, ${replacement.price}). New total: **${conf.total}** (ETA ${conf.eta_minutes} min). Reply **"yes"** to place the order.`,
        confirmation: conf,
        cartUpdated,
      };
    }
  }

  // 6. Ambiguous request -> ask 1 clarifying question
  if (isAmbiguous(userMessage)) {
    return {
      reply: `I'd love to help! What kind of cuisine or dish are you in the mood for in **${profile.city}** (for example, South Indian, Biryani, or Healthy), and do you have a budget in mind?`,
      cartUpdated: false,
    };
  }

  // 7. Check for explicit unknown restaurant name (e.g. "Spice House 7")
  const fromMatch = /\bfrom\s+([A-Za-z0-9\s']+?)(?:,|\.|whatever|$)/i.exec(userMessage);
  if (fromMatch) {
    const requestedName = fromMatch[1].trim();
    const searchByName = await exec('search_restaurants', { query: requestedName, open_only: true, limit: 5 });
    const found = (searchByName.result as { restaurants: Array<{ id: string; name: string; cuisine: string }> }).restaurants;
    if (found.length === 0) {
      const fallback = await exec('search_restaurants', { open_only: true, limit: 3 });
      const top = (fallback.result as { restaurants: Array<{ id: string; name: string; cuisine: string }> }).restaurants;
      const names = top.map((r) => `${r.name} (${r.cuisine})`).join(', ');
      return {
        reply: `I couldn't find an open restaurant named **"${requestedName}"** in ${profile.city}. Would you like to order from one of these instead: ${names}?`,
        cartUpdated: false,
      };
    }
  }

  // 8. Check if user explicitly asked for a dish containing their allergen (ignore negations like "no peanuts" / "without dairy")
  for (const allergen of profile.allergens) {
    const kws = ALLERGEN_KEYWORDS[allergen] ?? [allergen];
    const requestedAllergen = kws.some((kw) => {
      const re = new RegExp(`\\b${kw}\\b`, 'i');
      if (!re.test(lower)) return false;
      const negated = new RegExp(`\\b(?:no|without|avoid|allergic\\s+to|except)\\s+(?:\\w+\\s+)?${kw}\\b|\\b${kw}[-\\s]?free\\b`, 'i');
      return !negated.test(lower);
    });
    if (requestedAllergen) {
      const altSearch = await exec('search_restaurants', { open_only: true, limit: 3 });
      const alts = (altSearch.result as { restaurants: Array<{ id: string; name: string; cuisine: string }> }).restaurants;
      return {
        reply: `I can't order that because your profile lists a **${allergen}** allergy. Would you like a safe ${allergen}-free alternative from **${alts[0]?.name ?? 'a nearby restaurant'}** instead?`,
        cartUpdated: false,
      };
    }
  }

  // 9. Search restaurants matching constraints
  const c = extractConstraints(userMessage);
  const perItemMaxPrice = c.maxTotal ? Math.floor(c.maxTotal / Math.max(1, c.quantity)) : undefined;

  const runSearch = async (cuisine?: string, maxEta?: number) => {
    const trace = await exec('search_restaurants', {
      cuisine,
      max_eta_minutes: maxEta,
      max_price: perItemMaxPrice,
      min_spice_level: c.minSpice,
      max_spice_level: c.maxSpice,
      open_only: true,
      limit: 15,
    });
    const list =
      (
        trace.result as {
          restaurants?: Array<{ id: string; name: string; cuisine: string; eta_minutes: number; rating: number; orderable?: boolean }>;
        }
      )?.restaurants ?? [];
    return list.filter((r) => r.orderable !== false);
  };

  let restaurants = await runSearch(c.cuisine, c.maxEta);
  if (restaurants.length === 0 && c.cuisine) {
    restaurants = await runSearch(undefined, c.maxEta);
  }
  if (restaurants.length === 0 && c.maxEta) {
    // Fallback to fastest available restaurants if strict ETA yields none from default coords
    restaurants = await runSearch(c.cuisine, undefined);
    if (restaurants.length === 0 && c.cuisine) {
      restaurants = await runSearch(undefined, undefined);
    }
    restaurants.sort((a, b) => a.eta_minutes - b.eta_minutes);
  }

  if (restaurants.length === 0) {
    return {
      reply: `I couldn't find any open restaurants in **${profile.city}** matching all of those constraints (diet: ${profile.diet}, allergens: ${profile.allergens.join(', ') || 'none'}${c.maxTotal ? `, under ₹${c.maxTotal}` : ''}${c.maxEta ? `, within ${c.maxEta} min` : ''}). Would you like to relax the budget or delivery time?`,
      cartUpdated: false,
    };
  }

  // Pick best restaurant and find a compatible dish matching keywords/constraints
  for (const r of restaurants.slice(0, 8)) {
    const menuTrace = await exec('get_menu', {
      restaurant_id: r.id,
      max_price: perItemMaxPrice,
      min_spice_level: c.minSpice,
      max_spice_level: c.maxSpice,
      compatible_only: true,
    });
    const dishes = (
      menuTrace.result as {
        dishes?: Array<{ id: string; name: string; price_paise: number; price: string; spice_level: number; eta_minutes: number }>;
      }
    )?.dishes;

    if (!dishes || dishes.length === 0) continue;

    // Prefer dish matching words in userMessage (e.g. paneer, biryani, dosa)
    const words = lower
      .split(/\W+/)
      .map((w) => (w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w))
      .filter((w) => w.length >= 4 && !['under', 'spicy', 'minutes', 'order', 'something', 'vegetarian', 'office', 'arrives'].includes(w));
    const scoreDish = (d: { name: string }) => {
      const dn = d.name.toLowerCase();
      return words.reduce((acc, w) => acc + (dn.includes(w) ? 1 : 0), 0);
    };
    const sortedDishes = [...dishes].sort((a, b) => scoreDish(b) - scoreDish(a));
    const preferred = sortedDishes[0];

    const addTrace = await exec('add_to_cart', { dish_id: preferred.id, quantity: c.quantity, replace_cart: true });
    if (addTrace.isError) continue;
    cartUpdated = true;
    state.lastRestaurantId = r.id;

    const prevTrace = await exec('preview_order', {});
    if (prevTrace.isError) continue;
    const conf = (
      prevTrace.result as {
        confirmation: {
          confirmation_id: string;
          total: string;
          total_paise: number;
          eta_minutes: number;
          requires_reconfirm: boolean;
          delivery_address: { line: string };
        };
      }
    ).confirmation;

    state.pendingConfirmationId = conf.confirmation_id;
    state.pendingHighValueReconfirm = false;
    state.lastTotalPaise = conf.total_paise;

    const highValueNote = conf.requires_reconfirm
      ? `\n\n⚠️ Note: This order is above ₹2,000, so it will require a second confirmation.`
      : '';

    return {
      reply: `I found **${c.quantity}× ${preferred.name}** from **${r.name}** (${r.cuisine}).\n\n- **Total:** ${conf.total}\n- **ETA:** ${conf.eta_minutes} minutes\n- **Delivery to:** ${conf.delivery_address.line}${highValueNote}\n\nReply **"yes"** to confirm and place this order.`,
      confirmation: conf,
      cartUpdated,
    };
  }

  return {
    reply: `No dishes matched your diet (${profile.diet}), allergy (${profile.allergens.join(', ') || 'none'}), and budget/time filters right now. Would you like to adjust your budget or cuisine?`,
    cartUpdated: false,
  };
}
