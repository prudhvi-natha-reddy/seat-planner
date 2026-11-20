/**
 * Countdown maths, kept pure for unit tests.
 *
 * The browser's clock can be minutes off. The server sends `serverNow` with each order; we estimate
 * offset = serverTime - clientTime, using the midpoint of the request as the client time (this
 * halves the error caused by network latency). Every countdown then uses Date.now() + offset.
 */
export const clockOffset = (serverNowIso, sentAt, receivedAt) =>
  Date.parse(serverNowIso) - (sentAt + receivedAt) / 2;

/** Milliseconds left until `expiresAtIso` in server time; never negative. */
export const remainingMs = (expiresAtIso, offsetMs, now = Date.now()) =>
  Math.max(0, Date.parse(expiresAtIso) - (now + offsetMs));

/** 299_400 -> "5:00", 59_001 -> "1:00", 400 -> "0:01", 0 -> "0:00" (rounds up: never shows 0:00 early). */
export function formatCountdown(ms) {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
