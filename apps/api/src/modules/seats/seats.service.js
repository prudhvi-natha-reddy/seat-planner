import { Seat } from "./seat.model.js";
import { ordersService } from "../orders/orders.service.js";

/**
 * Single place where live state is merged into the snapshot. Phase 3: derived from Mongo orders.
 * Phase 4 switches holds to Redis keys; Phase 6 derives "sold" from the sold set / live tickets.
 * @returns {Promise<Map<string, "held" | "sold">>} seatId -> non-available status
 */
async function loadSeatStatuses(eventId) {
  return ordersService.seatStatusesFor(eventId);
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
