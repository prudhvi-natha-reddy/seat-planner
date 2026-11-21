import { ANALYTICS_TIMEZONE } from "@ticketing/shared";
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
