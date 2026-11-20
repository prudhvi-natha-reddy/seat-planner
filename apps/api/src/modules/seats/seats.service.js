import { Seat } from "./seat.model.js";
import { SeatHold } from "../holds/seatHold.model.js";
import { Ticket } from "../tickets/ticket.model.js";

/**
 * The single place where live state is merged into the snapshot.
 * held = an unexpired hold document; sold = a live ticket (sold wins if both somehow exist).
 * @returns {Promise<Map<string, "held" | "sold">>}
 */
export async function loadSeatStatuses(eventId, now = new Date()) {
  const [holds, tickets] = await Promise.all([
    SeatHold.find({ eventId, expiresAt: { $gt: now } }, { seatId: 1, _id: 0 }).lean(),
    Ticket.find({ eventId, isLive: true }, { seatId: 1, _id: 0 }).lean(),
  ]);
  const map = new Map();
  for (const h of holds) map.set(String(h.seatId), "held");
  for (const t of tickets) map.set(String(t.seatId), "sold");
  return map;
}

export async function getSeatSnapshot(eventId) {
  const [seats, statuses] = await Promise.all([
    // Projection: only what the map needs (no timestamps/eventId) keeps 2,000 seats small.
    Seat.find({ eventId }, { sectionId: 1, rowLabel: 1, seatNumber: 1, x: 1, y: 1 })
      .sort({ y: 1, x: 1 })
      .lean(),
    loadSeatStatuses(eventId),
  ]);
  return seats.map((s) => ({
    seatId: String(s._id),
    sectionId: String(s.sectionId),
    rowLabel: s.rowLabel,
    seatNumber: s.seatNumber,
    x: s.x,
    y: s.y,
    status: statuses.get(String(s._id)) ?? "available",
  }));
}
