import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { OrganizerApplication } from "../applications/organizerApplication.model.js";
import { paginate } from "../../lib/paginate.js";
import { AuditLog } from "./auditLog.model.js";

const counts = (rows) => Object.fromEntries(rows.map((r) => [r._id, r.n]));

/** Platform numbers for the admin home. Revenue: captured and kept (PAID orders), as in analytics. */
export async function platformStats() {
  const group = (Model, field) =>
    Model.aggregate([{ $group: { _id: `$${field}`, n: { $sum: 1 } } }]);
  const [users, events, orders, revenue, liveTickets, pendingApplications, failedRefunds] =
    await Promise.all([
      group(User, "role"),
      group(Event, "status"),
      group(Order, "status"),
      Order.aggregate([
        { $match: { status: "PAID" } },
        { $group: { _id: null, cents: { $sum: "$payment.amountCents" } } },
      ]),
      Ticket.countDocuments({ isLive: true }),
      OrganizerApplication.countDocuments({ status: "PENDING" }),
      Order.countDocuments({ "refund.status": "FAILED" }),
    ]);
  return {
    usersByRole: counts(users),
    eventsByStatus: counts(events),
    ordersByStatus: counts(orders),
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
