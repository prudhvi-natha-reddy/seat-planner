import mongoose from "mongoose";
import { HOLD_TTL_SECONDS, sumCents } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { Order } from "./order.model.js";
import { Seat } from "../seats/seat.model.js";
import { Section } from "../events/section.model.js";

/** Statuses that keep a seat off the market. */
export const ACTIVE_ORDER_STATUSES = ["PENDING", "PAYMENT_IN_PROGRESS", "PAID"];

/**
 * Builds order items with prices copied from each seat's section. Pure apart from the lookups,
 * so the price/total rule can be unit-tested on plain objects via `priceItems`.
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
  /**
   * NAIVE hold (Phase 3). Deliberately unsafe: the "is it taken?" read and the "create order" write are
   * two separate steps with no lock, so two requests arriving together can both pass the check and both
   * create an order for the same seat. Tagged `naive-booking`; Phase 4 replaces this with a Redis Lua
   * script + unique index. Kept readable so the before/after is clear in load-test results.
   */
  async createNaiveHold({ user, event, seatIds }) {
    if (event.status !== "published") {
      throw new AppError(409, "EVENT_NOT_ON_SALE", "Event is not on sale");
    }
    const now = Date.now();
    if (now < event.salesOpenAt.getTime() || now > event.salesCloseAt.getTime()) {
      throw new AppError(409, "EVENT_NOT_ON_SALE", "Sales are closed for this event");
    }

    const seats = await Seat.find({ _id: { $in: seatIds }, eventId: event._id }).lean();
    if (seats.length !== seatIds.length) {
      throw new AppError(400, "INVALID_SEAT", "Every seatId must belong to this event");
    }

    // Step 1: read. (Race window opens here.)
    const taken = await Order.find(
      {
        eventId: event._id,
        status: { $in: ACTIVE_ORDER_STATUSES },
        "items.seatId": { $in: seatIds },
      },
      { "items.seatId": 1 },
    ).lean();
    const takenIds = new Set(taken.flatMap((o) => o.items.map((i) => String(i.seatId))));
    const conflicts = seatIds.filter((id) => takenIds.has(id));
    if (conflicts.length) {
      throw new AppError(409, "SEATS_UNAVAILABLE", "Some seats are no longer available", {
        conflictingSeatIds: conflicts,
      });
    }

    const sections = await Section.find({ eventId: event._id }).lean();
    const { items, totalCents } = priceItems(
      seats,
      new Map(sections.map((s) => [String(s._id), s])),
    );

    // Step 2: write. Nothing stops a second request from reaching here with the same seats.
    return Order.create({
      userId: user.id,
      eventId: event._id,
      items,
      totalCents,
      status: "PENDING",
      holdExpiresAt: new Date(now + HOLD_TTL_SECONDS * 1000),
    });
  },

  /** Owner-only read; 404 for anyone else so order ids cannot be enumerated. */
  async getOwnedOrder(id, user) {
    const order = mongoose.isValidObjectId(id) ? await Order.findById(id).lean() : null;
    if (!order || (String(order.userId) !== user.id && user.role !== "admin")) {
      throw new AppError(404, "NOT_FOUND", "Order not found");
    }
    return order;
  },

  /** seatId -> "held" | "sold" for every seat in an active order of this event. */
  async seatStatusesFor(eventId) {
    const orders = await Order.find(
      { eventId, status: { $in: ACTIVE_ORDER_STATUSES } },
      { status: 1, "items.seatId": 1 },
    ).lean();
    const map = new Map();
    for (const o of orders) {
      const status = o.status === "PAID" ? "sold" : "held";
      for (const it of o.items) map.set(String(it.seatId), status);
    }
    return map;
  },
};
