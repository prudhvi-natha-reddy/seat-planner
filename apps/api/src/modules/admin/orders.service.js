import { ACTIVE_HOLD_STATUSES } from "@ticketing/shared";
import { AppError } from "../../lib/errors.js";
import { withTransaction, onStringIndex } from "../../lib/db.js";
import { paginate, escapeRegex, objectIdOr404 } from "../../lib/paginate.js";
import { emitSeatChanges, emitOrderUpdated } from "../../lib/seatEvents.js";
import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { describeTickets } from "../tickets/tickets.service.js";
import { releaseHold } from "../holds/holds.service.js";
import { enqueue } from "../outbox/outbox.js";
import { OutboxJob } from "../outbox/outboxJob.model.js";
import { WebhookEvent } from "../payments/webhookEvent.model.js";
import { releaseTickets } from "../purchases/purchases.js";
import { recordAudit } from "./audit.js";
import { AuditLog } from "./auditLog.model.js";

const notFound = () => new AppError(404, "NOT_FOUND", "Order not found");

/** What a support search box can contain: an order id, a Razorpay id, an email, or a name. */
async function searchFilter(q) {
  if (/^[a-f\d]{24}$/i.test(q)) return { _id: q };
  if (/^order_[A-Za-z0-9]+$/.test(q)) return { providerOrderId: onStringIndex(q) };
  if (/^pay_[A-Za-z0-9]+$/.test(q)) {
    // The order's own payment, the payment it refunded, or an extra payment refunded as a duplicate.
    // A payment has at most one refund job, keyed `refund:<payment id>` (the unique dedupe index).
    const jobs = await OutboxJob.find(
      { dedupeKey: onStringIndex(`refund:${q}`) },
      { payload: 1 },
    ).lean();
    const linked = jobs
      .map((j) => j.payload.orderId)
      .filter((id) => /^[a-f\d]{24}$/i.test(id ?? ""));
    return {
      $or: [
        { "payment.providerPaymentId": q },
        { "refund.providerPaymentId": onStringIndex(q) },
        { _id: { $in: linked } },
      ],
    };
  }
  const users = q.includes("@")
    ? await User.find({ email: q.toLowerCase() }, { _id: 1 }).lean()
    : await User.find({ name: new RegExp(escapeRegex(q), "i") }, { _id: 1 })
        .limit(200)
        .lean();
  return { userId: { $in: users.map((u) => u._id) } };
}

export async function searchOrders({ q, status, refundStatus, eventId, page, limit }) {
  const filter = {
    ...(q ? await searchFilter(q) : {}),
    ...(status ? { status } : {}),
    ...(refundStatus ? { "refund.status": refundStatus } : {}),
    ...(eventId ? { eventId } : {}),
  };
  const result = await paginate(Order, filter, {
    page,
    limit,
    sort: { createdAt: -1, _id: -1 },
    projection: {
      userId: 1,
      eventId: 1,
      items: 1,
      totalCents: 1,
      status: 1,
      refund: 1,
      createdAt: 1,
    },
  });
  const [users, events] = await Promise.all([
    User.find({ _id: { $in: result.items.map((o) => o.userId) } }, { name: 1, email: 1 }).lean(),
    Event.find({ _id: { $in: result.items.map((o) => o.eventId) } }, { title: 1 }).lean(),
  ]);
  const u = new Map(users.map((x) => [String(x._id), x]));
  const e = new Map(events.map((x) => [String(x._id), x]));
  return {
    ...result,
    items: result.items.map((o) => ({
      _id: String(o._id),
      status: o.status,
      totalCents: o.totalCents,
      seats: o.items.length,
      createdAt: o.createdAt,
      refund: o.refund ? { status: o.refund.status, reason: o.refund.reason } : null,
      buyer: u.has(String(o.userId))
        ? { name: u.get(String(o.userId)).name, email: u.get(String(o.userId)).email }
        : null,
      event: e.has(String(o.eventId))
        ? { _id: String(o.eventId), title: e.get(String(o.eventId)).title }
        : null,
    })),
  };
}

/** Everything support needs about one order, in one response. */
export async function orderDetail(id) {
  objectIdOr404(id, "Order not found");
  const order = await Order.findById(id).lean();
  if (!order) throw notFound();
  const providerIds = [order.providerOrderId].filter(Boolean);
  const [buyer, event, tickets, webhooks, jobs, audit] = await Promise.all([
    User.findById(order.userId, { name: 1, email: 1, role: 1 }).lean(),
    Event.findById(order.eventId, { title: 1, venue: 1, startsAt: 1, status: 1 }).lean(),
    Ticket.find({ orderId: order._id }).sort({ _id: 1 }).lean(),
    providerIds.length
      ? WebhookEvent.find({ providerOrderId: providerIds[0] }, { __v: 0 })
          .sort({ processedAt: 1 })
          .lean()
      : [],
    OutboxJob.find(
      {
        $or: [
          // Every job about this order names it, except reconcile, which is keyed by Razorpay's id.
          { "payload.orderId": String(order._id) },
          ...(order.providerOrderId
            ? [{ dedupeKey: onStringIndex(`reconcile:${order.providerOrderId}`) }]
            : []),
        ],
      },
      {
        type: 1,
        status: 1,
        attempts: 1,
        lastError: 1,
        nextAttemptAt: 1,
        payload: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    )
      .sort({ createdAt: 1 })
      .lean(),
    AuditLog.find({ targetType: "order", targetId: order._id }).sort({ at: -1 }).lean(),
  ]);
  const actors = await User.find(
    { _id: { $in: audit.map((a) => a.actorId) } },
    { name: 1, email: 1 },
  ).lean();
  const actorById = new Map(actors.map((a) => [String(a._id), a]));
  return {
    order,
    buyer,
    event,
    tickets: await describeTickets(tickets),
    webhooks,
    jobs: jobs.map((j) => ({
      _id: String(j._id),
      type: j.type,
      status: j.status,
      attempts: j.attempts,
      lastError: j.lastError ?? null,
      nextAttemptAt: j.nextAttemptAt,
      // Only the non-personal routing facts of the job.
      kind: j.payload?.kind ?? null,
      paymentId: j.payload?.paymentId ?? null,
      reason: j.payload?.reason ?? null,
      createdAt: j.createdAt,
    })),
    audit: audit.map((a) => ({
      ...a,
      actor: actorById.has(String(a.actorId))
        ? {
            name: actorById.get(String(a.actorId)).name,
            email: actorById.get(String(a.actorId)).email,
          }
        : null,
    })),
  };
}

/** Support: release a hold that is stuck (the buyer's own release, done for them, audited). */
export async function adminReleaseHold(admin, id, { reason }) {
  objectIdOr404(id, "Order not found");
  const order = await Order.findById(id).lean();
  if (!order) throw notFound();
  if (!ACTIVE_HOLD_STATUSES.includes(order.status)) {
    throw new AppError(409, "ORDER_NOT_ON_HOLD", "This order is not holding seats");
  }
  const released = await releaseHold(order, new Date(), {
    alsoInTransaction: (session) =>
      recordAudit(session, {
        actorId: admin.id,
        action: "HOLD_RELEASED",
        targetType: "order",
        targetId: order._id,
        reason,
        details: { previousStatus: order.status, seats: order.items.length },
      }),
  });
  emitOrderUpdated(order.userId, order._id, "CANCELLED");
  return released;
}

/**
 * Support refund of a PAID order: whole order only, and only if no ticket has been scanned. One
 * transaction cancels the tickets (conditional on VALID, so a gate scan racing this conflicts with it:
 * either the scan wins and the refund is refused, or the refund wins and the scan says INVALID),
 * returns them to the buyer's purchase count, marks the order REFUNDED with refund PENDING, queues the
 * Razorpay refund and the email in the outbox, and writes the audit record. Razorpay itself is called
 * only by the outbox worker, which checks the payment's existing refunds first, so it never refunds
 * twice; and an order can only be PAID -> REFUNDED once.
 */
export async function adminRefundOrder(admin, id, { reason }) {
  objectIdOr404(id, "Order not found");
  const result = await withTransaction(async (session) => {
    const now = new Date();
    const order = await Order.findById(id, null, { session }).lean();
    if (!order) throw notFound();
    if (order.status !== "PAID") {
      throw new AppError(409, "ORDER_NOT_REFUNDABLE", "Only a paid order can be refunded");
    }
    const tickets = await Ticket.find(
      { orderId: order._id },
      { status: 1, seatId: 1 },
      { session },
    ).lean();
    if (tickets.some((t) => t.status === "USED")) {
      throw new AppError(
        409,
        "TICKET_USED",
        "A ticket on this order was already scanned at the gate",
      );
    }
    const cancelled = await Ticket.updateMany(
      { orderId: order._id, status: "VALID", isLive: true },
      { $set: { status: "CANCELLED", isLive: false } },
      { session },
    );
    if (cancelled.modifiedCount !== order.items.length) {
      throw new AppError(
        409,
        "ORDER_CHANGED",
        "The order's tickets changed. Look again and retry.",
      );
    }
    await releaseTickets(session, {
      eventId: order.eventId,
      userId: order.userId,
      n: cancelled.modifiedCount,
    });

    const { providerPaymentId, amountCents } = order.payment;
    await Order.updateOne(
      { _id: order._id, status: "PAID" },
      {
        $set: {
          status: "REFUNDED",
          refund: {
            reason: "SUPPORT",
            status: "PENDING",
            providerPaymentId,
            amountCents,
            requestedAt: now,
          },
        },
      },
      { session },
    );
    const orderId = String(order._id);
    await enqueue(session, {
      type: "refund",
      payload: { orderId, paymentId: providerPaymentId, amountCents, reason: "SUPPORT" },
      dedupeKey: `refund:${providerPaymentId}`,
    });
    await enqueue(session, {
      type: "email",
      payload: { kind: "refund", orderId },
      dedupeKey: `email:refund:${orderId}`,
    });
    await recordAudit(session, {
      actorId: admin.id,
      action: "ORDER_REFUNDED",
      targetType: "order",
      targetId: order._id,
      reason,
      details: { amountCents, paymentId: providerPaymentId, tickets: cancelled.modifiedCount },
      at: now,
    });
    return { order, seatIds: tickets.map((t) => String(t.seatId)) };
  });
  // After commit: the seats are on sale again, and the buyer's open pages hear about it.
  emitSeatChanges(result.order.eventId, result.seatIds, "available");
  emitOrderUpdated(result.order.userId, result.order._id, "REFUNDED");
  return Order.findById(id).lean();
}

/**
 * Support: try a FAILED refund again. Re-queues the same outbox job (same dedupeKey), so there is
 * still exactly one refund job per payment; the worker checks Razorpay's refunds before creating one.
 */
export async function adminRetryRefund(admin, id, { reason }) {
  objectIdOr404(id, "Order not found");
  return withTransaction(async (session) => {
    const now = new Date();
    const order = await Order.findById(id, null, { session }).lean();
    if (!order) throw notFound();
    if (order.status !== "REFUNDED" || order.refund?.status !== "FAILED") {
      throw new AppError(409, "REFUND_NOT_FAILED", "Only a failed refund can be retried");
    }
    const { providerPaymentId: paymentId, amountCents } = order.refund;
    await Order.updateOne(
      { _id: order._id, "refund.status": "FAILED" },
      { $set: { "refund.status": "PENDING" } },
      { session },
    );
    const dedupeKey = `refund:${paymentId}`;
    const job = await OutboxJob.findOne(
      { dedupeKey: onStringIndex(dedupeKey) },
      { status: 1, lastError: 1 },
      { session },
    ).lean();
    if (job) {
      await OutboxJob.updateOne(
        { _id: job._id },
        { $set: { status: "PENDING", attempts: 0, nextAttemptAt: now, lastError: null } },
        { session },
      );
    } else {
      await enqueue(session, {
        type: "refund",
        payload: {
          orderId: String(order._id),
          paymentId,
          amountCents,
          reason: order.refund.reason,
        },
        dedupeKey,
      });
    }
    await recordAudit(session, {
      actorId: admin.id,
      action: "REFUND_RETRIED",
      targetType: "order",
      targetId: order._id,
      reason,
      details: { paymentId, previousError: job?.lastError ?? null },
      at: now,
    });
    return Order.findById(id, null, { session }).lean();
  });
}
