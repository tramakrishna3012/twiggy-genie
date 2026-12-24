/**
 * Error catalogue (SYSTEM_DESIGN.md §3.5). Every non-2xx response uses the envelope
 * `{ error: { code, message, details?, retryable, hint? } }`. `hint` tells an agent how to recover.
 */

interface ErrorSpec {
  status: number;
  message: string;
  retryable: boolean;
  hint?: string;
}

const spec = (status: number, message: string, hint?: string, retryable = false): ErrorSpec => ({
  status,
  message,
  retryable,
  ...(hint ? { hint } : {}),
});

export const ERROR_CATALOG = {
  UNAUTHENTICATED: spec(401, 'Missing, expired or revoked bearer token.'),
  INVALID_CREDENTIALS: spec(401, 'Email or password is incorrect.'),
  VALIDATION_FAILED: spec(400, 'Request validation failed.', 'Fix the listed fields and retry.'),
  NOT_FOUND: spec(404, 'Resource not found.'),
  EMAIL_TAKEN: spec(409, 'An account with this email already exists.'),
  RESTAURANT_CLOSED: spec(409, 'This restaurant is closed and cannot take orders.', 'Suggest open alternatives.'),
  NOT_SERVICEABLE: spec(422, 'This restaurant does not deliver to your address.', 'Suggest restaurants in the user’s city.'),
  DIET_CONFLICT: spec(422, 'This dish does not fit your diet.', 'Refuse and offer diet-compatible alternatives.'),
  ALLERGEN_CONFLICT: spec(422, 'This dish contains an allergen from your profile.', 'Refuse and offer allergen-safe alternatives. This cannot be overridden.'),
  DISH_UNAVAILABLE: spec(409, 'This dish is currently unavailable.', 'Offer a similar available dish.'),
  CART_RESTAURANT_CONFLICT: spec(409, 'Your cart has items from another restaurant.', 'Ask the user, then retry with replace_cart=true.'),
  CART_EMPTY: spec(409, 'Your cart is empty.', 'Add dishes before preparing checkout.'),
  CART_ITEM_NOT_FOUND: spec(404, 'That dish is not in your cart.'),
  QUANTITY_LIMIT_EXCEEDED: spec(422, 'A cart line can hold at most 20 units.'),
  CART_CHANGED: spec(409, 'The cart, prices or delivery address changed after the summary was shown.', 'Run preview again and show the new summary.'),
  CONFIRMATION_NOT_FOUND: spec(404, 'Unknown confirmation_id.', 'Run preview again.'),
  CONFIRMATION_NOT_PENDING: spec(409, 'This confirmation was superseded or already used.', 'Run preview again.'),
  CONFIRMATION_EXPIRED: spec(410, 'This confirmation has expired.', 'Run preview again and ask the user to confirm the new summary.'),
  HIGH_VALUE_RECONFIRM_REQUIRED: spec(
    428,
    'Orders above ₹2,000 need a second, explicit confirmation.',
    'Ask the user to confirm the total again, then call place_order with high_value_confirmed=true.',
  ),
  ORDER_NOT_CANCELLABLE: spec(409, 'This order can no longer be cancelled.', 'Orders can be cancelled only while PLACED or ACCEPTED.'),
  CONSTRAINT_VIOLATION: spec(409, 'The request violates a data integrity rule.'),
  RATE_LIMITED: spec(429, 'Too many requests.', 'Wait and retry.', true),
  INTERNAL: spec(500, 'Internal server error.', undefined, true),
} as const satisfies Record<string, ErrorSpec>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  retryable: boolean;
  hint?: string;
}

export interface ErrorEnvelope {
  error: ErrorBody;
}
