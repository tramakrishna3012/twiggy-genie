/** ULID-style identifiers (`ord_01JH…`). Uses Web Crypto, so it works in Node and browsers. */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function ulid(now: number = Date.now()): string {
  let t = Math.floor(now);
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let rand = '';
  // 256 is a multiple of 32, so `% 32` is unbiased.
  for (const b of bytes) rand += CROCKFORD.charAt(b % 32);
  return time + rand;
}

export type IdPrefix = 'usr' | 'ses' | 'cart' | 'oc' | 'ord';

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`;
}
