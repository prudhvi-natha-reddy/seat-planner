import { EventEmitter } from "node:events";

/**
 * In-process bus for seat changes. Services emit here AFTER their transaction commits; Phase 6 will
 * forward these to Socket.io rooms (and Phase 10 across instances via Redis).
 *
 * Events:
 *  - "seats:update" { eventId, changes: [{ seatId, status }] }
 *  - "hold:expired" { userId, orderId }
 *  - "order:updated" { userId, orderId, status }   (paid or refunded, e.g. by a webhook)
 *  - "user:connections-revoked" { userId, reason }  (logout, role change, session ended: every open
 *                                                    live-update connection of that user is closed)
 */
export const seatEvents = new EventEmitter();

export function emitSeatChanges(eventId, seatIds, status) {
  if (!seatIds.length) return;
  seatEvents.emit("seats:update", {
    eventId: String(eventId),
    changes: seatIds.map((id) => ({ seatId: String(id), status })),
  });
}

export function emitHoldExpired(userId, orderId) {
  seatEvents.emit("hold:expired", { userId: String(userId), orderId: String(orderId) });
}

export function emitOrderUpdated(userId, orderId, status) {
  seatEvents.emit("order:updated", { userId: String(userId), orderId: String(orderId), status });
}

/**
 * Closes every live-update connection the user has open (all tabs, all devices). Emitted after the
 * change is committed, so the reconnect that follows reads the new state.
 * @param {"logout" | "role-changed" | "session-ended"} reason
 */
export function emitConnectionsRevoked(userId, reason) {
  seatEvents.emit("user:connections-revoked", { userId: String(userId), reason });
}
