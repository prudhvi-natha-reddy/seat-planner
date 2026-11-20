/** A random, URL-safe key. randomUUID needs a secure context (https or localhost); fall back otherwise. */
export function randomKey() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * One Idempotency-Key per hold ATTEMPT: the same selection keeps its key (so a retry after a network
 * failure cannot create a second order); a different selection gets a fresh key.
 * @param {{ signature: string, key: string } | null} previous
 * @param {string[]} seatIds
 */
export function keyForSelection(previous, seatIds, makeKey = randomKey) {
  const signature = [...seatIds].sort().join(",");
  return previous?.signature === signature ? previous : { signature, key: makeKey() };
}
