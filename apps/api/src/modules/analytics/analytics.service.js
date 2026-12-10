import mongoose from "mongoose";
import { ANALYTICS_TIMEZONE, EVENT_STATUSES } from "@ticketing/shared";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { SeatHold } from "../holds/seatHold.model.js";
import { Seat } from "../seats/seat.model.js";
import { Section } from "../events/section.model.js";

/**
 * Organizer analytics for one event, computed in MongoDB.
 *
 * Money counts only what was captured AND kept: orders in status PAID. A REFUNDED order (seats
 * taken, wrong amount, support refund...) is excluded entirely, and so is an extra payment that was
 * refunded as a duplicate (it never becomes an order's payment). Revenue uses the prices the buyer
 * actually paid, copied into the order at hold time, so a later price edit never rewrites history.
 *
 * Occupancy counts seats: sold = live tickets, held = unexpired holds, per section.
 */
export async function eventAnalytics(event, now = new Date()) {
  const eventId = event._id;
  const paid = { eventId, status: "PAID" };

  const [totals] = await Order.aggregate([
    { $match: paid },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        tickets: { $sum: { $size: "$items" } },
        revenueCents: { $sum: "$payment.amountCents" },
      },
    },
  ]);

  // Calendar days in IST, from the moment the payment was captured.
  const salesByDay = await Order.aggregate([
    { $match: paid },
    {
      $group: {
        _id: {
          $dateToString: {
            format: "%Y-%m-%d",
            date: "$payment.capturedAt",
            timezone: ANALYTICS_TIMEZONE,
          },
        },
        orders: { $sum: 1 },
        tickets: { $sum: { $size: "$items" } },
        revenueCents: { $sum: "$payment.amountCents" },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, date: "$_id", orders: 1, tickets: 1, revenueCents: 1 } },
  ]);

  // Revenue per section: each paid item at its own price, mapped to its seat's section.
  const revenueBySection = await Order.aggregate([
    { $match: paid },
    { $unwind: "$items" },
    { $lookup: { from: "seats", localField: "items.seatId", foreignField: "_id", as: "seat" } },
    { $unwind: "$seat" },
    { $group: { _id: "$seat.sectionId", revenueCents: { $sum: "$items.priceCents" } } },
  ]);

  const countBySection = (Model, match) =>
    Model.aggregate([
      { $match: match },
      { $lookup: { from: "seats", localField: "seatId", foreignField: "_id", as: "seat" } },
      { $unwind: "$seat" },
      { $group: { _id: "$seat.sectionId", n: { $sum: 1 } } },
    ]);
  const [seatsBySection, soldBySection, heldBySection, sections] = await Promise.all([
    Seat.aggregate([{ $match: { eventId } }, { $group: { _id: "$sectionId", n: { $sum: 1 } } }]),
    countBySection(Ticket, { eventId, isLive: true }),
    countBySection(SeatHold, { eventId, expiresAt: { $gt: now } }),
    Section.find({ eventId }, { name: 1, color: 1, priceCents: 1 }).sort({ _id: 1 }).lean(),
  ]);
  const lookup = (rows, field = "n") => new Map(rows.map((r) => [String(r._id), r[field]]));
  const [seatsMap, soldMap, heldMap, revenueMap] = [
    lookup(seatsBySection),
    lookup(soldBySection),
    lookup(heldBySection),
    lookup(revenueBySection, "revenueCents"),
  ];

  const bySection = sections.map((s) => {
    const id = String(s._id);
    const seats = seatsMap.get(id) ?? 0;
    const sold = soldMap.get(id) ?? 0;
    const held = heldMap.get(id) ?? 0;
    return {
      sectionId: id,
      name: s.name,
      color: s.color,
      priceCents: s.priceCents,
      seats,
      sold,
      held,
      available: Math.max(0, seats - sold - held),
      revenueCents: revenueMap.get(id) ?? 0,
    };
  });
  const sum = (key) => bySection.reduce((n, s) => n + s[key], 0);

  return {
    event: {
      _id: String(eventId),
      title: event.title,
      status: event.status,
      startsAt: event.startsAt,
    },
    currency: "INR",
    timezone: ANALYTICS_TIMEZONE,
    generatedAt: now,
    totals: {
      orders: totals?.orders ?? 0,
      ticketsSold: totals?.tickets ?? 0,
      revenueCents: totals?.revenueCents ?? 0,
      seats: sum("seats"),
      sold: sum("sold"),
      held: sum("held"),
    },
    salesByDay,
    sections: bySection,
  };
}

/**
 * Paid sales per event, by the money rule above (orders in status PAID only; tickets are the items
 * of those orders; revenue is what was captured and kept). Reads the `{ eventId, status }` index.
 * @param {Array<import("mongoose").Types.ObjectId>} eventIds
 * @returns {Promise<Map<string, { orders: number, ticketsSold: number, revenueCents: number }>>}
 */
export async function paidSalesByEvent(eventIds) {
  if (!eventIds.length) return new Map();
  const rows = await Order.aggregate([
    { $match: { eventId: { $in: eventIds }, status: "PAID" } },
    {
      $group: {
        _id: "$eventId",
        orders: { $sum: 1 },
        tickets: { $sum: { $size: "$items" } },
        revenueCents: { $sum: "$payment.amountCents" },
      },
    },
  ]);
  return new Map(
    rows.map((r) => [
      String(r._id),
      { orders: r.orders, ticketsSold: r.tickets, revenueCents: r.revenueCents },
    ]),
  );
}

const NO_SALES = Object.freeze({ orders: 0, ticketsSold: 0, revenueCents: 0 });
export const UPCOMING_LIMIT = 5;

/**
 * Upgrade U2 (D9): the organizer Dashboard, over the organizer's own events only.
 *  - eventsByStatus: every status, zeros included;
 *  - upcoming: the next events that have not started and are not cancelled (drafts included, so
 *    unfinished setup shows), soonest first, each with its own paid sales;
 *  - sales: paid orders, tickets sold and revenue across all of them, by the same rule as the
 *    per-event analytics (so the Dashboard total equals the sum of each event's analytics).
 */
export async function organizerSummary(organizerId, now = new Date()) {
  const organizer = new mongoose.Types.ObjectId(String(organizerId));
  const [statusRows, upcoming, eventIds] = await Promise.all([
    // Reads the { organizerId, createdAt, _id } index's organizerId prefix.
    Event.aggregate([
      { $match: { organizerId: organizer } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]),
    // { organizerId, startsAt, _id } gives this order directly (no in-memory sort).
    Event.find(
      {
        organizerId: organizer,
        startsAt: { $gte: now },
        status: { $in: EVENT_STATUSES.filter((s) => s !== "cancelled") },
      },
      { title: 1, venue: 1, startsAt: 1, status: 1 },
    )
      .sort({ startsAt: 1, _id: 1 })
      .limit(UPCOMING_LIMIT)
      .lean(),
    Event.distinct("_id", { organizerId: organizer }),
  ]);
  const sales = await paidSalesByEvent(eventIds);
  const counts = new Map(statusRows.map((r) => [r._id, r.n]));
  const eventsByStatus = Object.fromEntries(EVENT_STATUSES.map((s) => [s, counts.get(s) ?? 0]));
  const total = (key) => [...sales.values()].reduce((n, s) => n + s[key], 0);
  return {
    eventsByStatus,
    totalEvents: eventIds.length,
    upcoming: upcoming.map((e) => ({
      _id: String(e._id),
      title: e.title,
      venue: e.venue,
      startsAt: e.startsAt,
      status: e.status,
      ...(sales.get(String(e._id)) ?? NO_SALES),
    })),
    sales: {
      orders: total("orders"),
      ticketsSold: total("ticketsSold"),
      revenueCents: total("revenueCents"),
    },
    currency: "INR",
    generatedAt: now,
  };
}
