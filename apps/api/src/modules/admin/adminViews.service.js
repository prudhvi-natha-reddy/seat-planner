import { ROLES, EVENT_STATUSES, ORDER_STATUSES } from "@ticketing/shared";
import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { OrganizerApplication } from "../applications/organizerApplication.model.js";
import { paginate } from "../../lib/paginate.js";
import { AuditLog } from "./auditLog.model.js";
import { refundStateFilter } from "./orders.service.js";
import { paidSalesByEvent } from "../analytics/analytics.service.js";

/**
 * How many documents have each value of `field`, values with none left out. One count per known
 * value, each answered from an index that starts with `field` (no document is read), instead of a
 * $group over the whole collection, which reads every document.
 */
async function countBy(Model, field, values) {
  const ns = await Promise.all(values.map((v) => Model.countDocuments({ [field]: v })));
  return Object.fromEntries(values.map((v, i) => [v, ns[i]]).filter(([, n]) => n > 0));
}

/** Platform numbers for the admin home. Revenue: captured and kept (PAID orders), as in analytics. */
export async function platformStats() {
  const [users, events, orders, revenue, liveTickets, pendingApplications, failedRefunds] =
    await Promise.all([
      countBy(User, "role", ROLES),
      countBy(Event, "status", EVENT_STATUSES),
      countBy(Order, "status", ORDER_STATUSES),
      Order.aggregate([
        { $match: { status: "PAID" } },
        { $group: { _id: null, cents: { $sum: "$payment.amountCents" } } },
      ]),
      // Read from the live-ticket index (partial on isLive: true): every key in it is a live
      // ticket, so counting its keys reads no documents. Without the hint MongoDB scans the
      // collection, since the query names no indexed field.
      Ticket.countDocuments({ isLive: true }).hint("uniq_live_ticket_per_seat"),
      OrganizerApplication.countDocuments({ status: "PENDING" }),
      // Orders with a failed refund: their own, or an extra payment's (MS-7).
      Order.countDocuments(refundStateFilter("FAILED")),
    ]);
  return {
    usersByRole: users,
    eventsByStatus: events,
    ordersByStatus: orders,
    revenueCents: revenue[0]?.cents ?? 0,
    liveTickets,
    pendingApplications,
    failedRefunds,
  };
}

/** The audit log, newest first, filterable by action, actor, target and date range. */
export async function listAudit({ action, actorId, targetType, targetId, from, to, page, limit }) {
  const filter = {
    ...(action ? { action } : {}),
    ...(actorId ? { actorId } : {}),
    ...(targetType ? { targetType } : {}),
    ...(targetId ? { targetId } : {}),
    ...(from || to ? { at: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } } : {}),
  };
  const result = await paginate(AuditLog, filter, { page, limit, sort: { at: -1, _id: -1 } });
  const actors = await User.find(
    { _id: { $in: result.items.map((a) => a.actorId) } },
    { name: 1, email: 1 },
  ).lean();
  const byId = new Map(actors.map((a) => [String(a._id), a]));
  return {
    ...result,
    items: result.items.map((a) => ({
      _id: String(a._id),
      action: a.action,
      targetType: a.targetType,
      targetId: String(a.targetId),
      reason: a.reason,
      details: a.details,
      at: a.at,
      actor: byId.has(String(a.actorId))
        ? {
            _id: String(a.actorId),
            name: byId.get(String(a.actorId)).name,
            email: byId.get(String(a.actorId)).email,
          }
        : { _id: String(a.actorId), name: "Deleted account", email: "" },
    })),
  };
}

/**
 * Upgrade U2 (D10): every event on the platform, read-only, latest date first, with its organizer
 * and paid sales (the analytics money rule). No moderation actions: those wait for the approved
 * event-lifecycle policies.
 *
 * "All statuses" is an `$in` over every status rather than no filter: MongoDB then reads the
 * `{ status, startsAt, _id }` index once per status and merges the ranges in date order, so the
 * page never needs an in-memory sort.
 */
export async function listEvents({ status, page, limit }) {
  const result = await paginate(
    Event,
    { status: status ?? { $in: EVENT_STATUSES } },
    {
      page,
      limit,
      sort: { startsAt: -1, _id: -1 },
      projection: { title: 1, venue: 1, status: 1, startsAt: 1, organizerId: 1, createdAt: 1 },
    },
  );
  const [organizers, sales] = await Promise.all([
    User.find(
      { _id: { $in: [...new Set(result.items.map((e) => String(e.organizerId)))] } },
      { name: 1, email: 1 },
    ).lean(),
    paidSalesByEvent(result.items.map((e) => e._id)),
  ]);
  const byId = new Map(organizers.map((u) => [String(u._id), u]));
  return {
    ...result,
    items: result.items.map((e) => {
      const organizer = byId.get(String(e.organizerId));
      const s = sales.get(String(e._id));
      return {
        _id: String(e._id),
        title: e.title,
        venue: e.venue,
        status: e.status,
        startsAt: e.startsAt,
        createdAt: e.createdAt,
        organizer: organizer
          ? { _id: String(organizer._id), name: organizer.name, email: organizer.email }
          : null,
        sales: {
          orders: s?.orders ?? 0,
          ticketsSold: s?.ticketsSold ?? 0,
          revenueCents: s?.revenueCents ?? 0,
        },
      };
    }),
  };
}
