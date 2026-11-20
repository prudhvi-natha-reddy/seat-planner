import mongoose from "mongoose";
import { sumCents } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { Order } from "./order.model.js";

/**
 * Builds order items with prices copied from each seat's section, and the server-side total.
 * Pure (plain objects in, plain objects out), so the money rule is unit-tested without a database.
 */
export function priceItems(seats, sectionsById) {
  const items = seats.map((seat) => {
    const section = sectionsById.get(String(seat.sectionId));
    if (!section) throw new AppError(500, "INTERNAL", "Seat has no section");
    return { seatId: seat._id, priceCents: section.priceCents };
  });
  return { items, totalCents: sumCents(items) };
}

export const ordersService = {
  /** Owner-only read; 404 for anyone else so order ids cannot be enumerated. Admin bypasses. */
  async getOwnedOrder(id, user) {
    const order = mongoose.isValidObjectId(id) ? await Order.findById(id).lean() : null;
    if (!order || (String(order.userId) !== user.id && user.role !== "admin")) {
      throw new AppError(404, "NOT_FOUND", "Order not found");
    }
    return order;
  },
};
