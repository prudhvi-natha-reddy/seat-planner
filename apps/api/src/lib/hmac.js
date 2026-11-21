import crypto from "node:crypto";

const sign = (ticketId, secret) =>
  crypto.createHmac("sha256", secret).update(`ticket:${ticketId}`).digest("base64url");

/**
 * What a ticket's QR code contains: "<ticketId>.<signature>". Anyone can read the id, but only the
 * server can produce a matching signature, so a QR code cannot be invented or edited (changing the
 * id breaks the signature). Copying a real QR still works once: the scan marks it USED (Phase 8).
 */
export const signTicketPayload = (ticketId, secret) =>
  `${ticketId}.${sign(String(ticketId), secret)}`;

/** @returns {string | null} the ticket id if the signature is genuine, otherwise null */
export function verifyTicketPayload(payload, secret) {
  if (typeof payload !== "string" || payload.length > 200) return null;
  const match = /^([a-f\d]{24})\.([A-Za-z0-9_-]{43})$/.exec(payload);
  if (!match) return null;
  const [, ticketId, signature] = match;
  const ok = crypto.timingSafeEqual(Buffer.from(sign(ticketId, secret)), Buffer.from(signature));
  return ok ? ticketId : null;
}
