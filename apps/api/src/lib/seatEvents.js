import { EventEmitter } from "node:events";

/**
 * In-process bus for seat changes. Services emit here AFTER their transaction commits; Phase 6 will
 * forward these to Socket.io rooms (and Phase 10 across instances via Redis).
 *
 * Events:
 *  - "seats:update" { eventId, changes: [{ seatId, status }] }
 *  - "hold:expired" { userId, orderId }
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
