import { Seat } from "./seat.model.js";

/**
 * Phase 2: every seat is "available". This is the single place that will merge live state in later:
 * Redis hold keys -> "held" (Phase 4) and the sold set / live tickets -> "sold" (Phase 6).
 * @returns {Promise<Map<string, "held" | "sold">>} seatId -> non-available status
 */
async function loadSeatStatuses(_eventId) {
  return new Map();
}

export async function getSeatSnapshot(eventId) {
  const [seats, statuses] = await Promise.all([
    Seat.find({ eventId }).sort({ y: 1, x: 1 }).lean(),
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
