// Secret Santa draw logic as a plain ES module (runs in the browser and in Node tests).
// Randomness comes from crypto.getRandomValues with rejection sampling, so it is unbiased.

const MAX_ATTEMPTS = 1000;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0 O 1 I L

// Uniform integer in [0, max) without modulo bias.
export function randomInt(max) {
  if (!Number.isInteger(max) || max < 1 || max > 2 ** 32) throw new Error("Invalid range.");
  const limit = Math.floor(2 ** 32 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

export function randomCode(length) {
  return Array.from({ length }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

// Fisher-Yates shuffle. Returns a new array.
export function shuffle(items) {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Throws unless `map` (giver -> receiver) is valid for `ids`: every id gives once,
// receives once, and nobody gets themself.
export function validateAssignments(ids, map) {
  if (Object.keys(map).length !== ids.length) throw new Error("Invalid draw: wrong number of assignments.");
  const receivers = new Set();
  for (const id of ids) {
    const to = map[id];
    if (typeof to !== "string" || !ids.includes(to)) throw new Error("Invalid draw: unknown receiver.");
    if (to === id) throw new Error("Invalid draw: someone was assigned to themself.");
    if (receivers.has(to)) throw new Error("Invalid draw: someone receives twice.");
    receivers.add(to);
  }
}

// Returns { giverId: receiverId }. Reshuffles until nobody is paired with themself.
export function drawAssignments(ids) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error("Invalid participant list.");
  if (ids.length < 2) throw new Error("At least 2 participants are required.");
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const order = shuffle(ids);
    if (order.some((receiver, i) => receiver === ids[i])) continue;
    const map = {};
    ids.forEach((giver, i) => { map[giver] = order[i]; });
    validateAssignments(ids, map);
    return map;
  }
  throw new Error("Could not generate a valid draw.");
}
