// MS-7 (F1, agreed 2026-11-22): an extra payment on an order (the buyer paid twice) and its refund
// are recorded on the order, a financial record kept with no automatic deletion, instead of only in
// the refund job and webhook summaries that are deleted after 90 days. One entry and one refund per
// extra payment, whatever confirms it and however often; support can find, filter and retry it.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  env,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { createRazorpayMock } from "./razorpayMock.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { WebhookEvent } from "../src/modules/payments/webhookEvent.model.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import { AuditLog } from "../src/modules/admin/auditLog.model.js";
import { runOutboxOnce, MAX_ATTEMPTS } from "../src/modules/outbox/outbox.js";
import { createOutboxHandlers } from "../src/modules/outbox/outbox.handlers.js";
import { createPaymentsService, toPayment } from "../src/modules/payments/payments.service.js";

let rzp;
let app;
let payments;
let runOutbox;
beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  payments = createPaymentsService({ razorpay: rzp.client, env });
  app = buildApp({ razorpay: rzp.client, payments });
  const mailer = { send: async () => ({}), close() {} };
  const { handlers, onFailed } = createOutboxHandlers({
    razorpay: rzp.client,
    mailer,
    env,
    payments,
  });
  runOutbox = () => runOutboxOnce({ handlers, onFailed });
});
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  rzp.reset();
});
afterEach(() => vi.restoreAllMocks());

const P = "/api/v1";
const deliver = ({ body, headers }) =>
  request(app).post(`${P}/webhooks/razorpay`).set(headers).send(body);
const confirm = (buyer, orderId, payment) =>
  request(app)
    .post(`${P}/orders/${orderId}/payment`)
    .set(buyer.headers)
    .send(rzp.checkoutResponse(payment));
const orderDoc = (id) => Order.findById(id).lean();
const refundWebhook = (payment, status, id = "rfnd_extra0000001") =>
  rzp.webhook(status === "processed" ? "refund.processed" : "refund.failed", {
    refund: { id, entity: "refund", amount: payment.amount, payment_id: payment.id, status },
    payment,
  });

/** A buyer's order paid once by the Checkout callback, plus a second captured payment for it. */
async function paidTwice() {
  const ev = await createPublishedEvent(app);
  const buyer = await userWithAuth("buyer");
  const held = await request(app)
    .post(`${P}/events/${ev.eventId}/holds`)
    .set(buyer.headers)
    .send({ seatIds: ev.seatIds.slice(0, 2) });
  const co = await request(app)
    .post(`${P}/orders/${held.body.order._id}/checkout`)
    .set(buyer.headers);
  const first = rzp.pay(co.body.checkout.providerOrderId);
  expect((await confirm(buyer, held.body.order._id, first)).body.order.status).toBe("PAID");
  const second = rzp.pay(co.body.checkout.providerOrderId);
  return { ev, buyer, orderId: held.body.order._id, first, second };
}
/** ...and the second payment confirmed once, by a webhook. */
async function withExtraPayment() {
  const t = await paidTwice();
  const res = await deliver(rzp.webhook("payment.captured", { payment: t.second }));
  expect(res.body.outcome).toBe("DUPLICATE_PAYMENT_REFUNDED");
  return t;
}
const refundJobs = (paymentId) => OutboxJob.countDocuments({ dedupeKey: `refund:${paymentId}` });

describe("an extra payment is recorded on its order, once", () => {
  it("confirmed by two webhooks, a repeated delivery and the callback at once: one entry, one job, one refund", async () => {
    const { buyer, orderId, first, second } = await paidTwice();
    const before = await orderDoc(orderId);
    const captured = rzp.webhook("payment.captured", { payment: second });
    const results = await Promise.all([
      deliver(captured),
      deliver(captured), // Razorpay delivering the same event twice
      deliver(rzp.webhook("order.paid", { payment: second })),
      confirm(buyer, orderId, second),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(results.filter((r) => r.body.outcome === "DUPLICATE_PAYMENT_REFUNDED").length).toBe(3);

    const order = await orderDoc(orderId);
    expect(order.extraPayments).toHaveLength(1);
    const [extra] = order.extraPayments;
    // Ids, amounts, the method name and times: nothing personal, no payment credentials.
    expect(Object.keys(extra).sort()).toEqual(
      [
        "amountCents",
        "capturedAt",
        "currency",
        "detectedAt",
        "method",
        "providerPaymentId",
        "refund",
        "settledPaymentId",
      ].sort(),
    );
    expect(extra).toMatchObject({
      providerPaymentId: second.id,
      settledPaymentId: first.id, // the payment the order kept: original, duplicate, refund linked
      amountCents: second.amount,
      currency: "INR",
      refund: {
        reason: "DUPLICATE_PAYMENT",
        status: "PENDING",
        providerRefundId: null,
        amountCents: second.amount,
        processedAt: null,
      },
    });
    expect(extra.detectedAt).toBeInstanceOf(Date);
    expect(extra.refund.requestedAt).toBeInstanceOf(Date);
    // The order itself is as it was: its payment, status, refund and tickets.
    expect(order.payment).toEqual(before.payment);
    expect(order.status).toBe("PAID");
    expect(order.refund).toBeUndefined();
    expect(await Ticket.countDocuments({ orderId, isLive: true })).toBe(2);

    expect(await refundJobs(second.id)).toBe(1);
    await runOutbox();
    expect(rzp.refunds.get(second.id)).toHaveLength(1);
    expect(rzp.refunds.get(first.id)).toBeUndefined();
  });

  it("five settlements of the same payment at once (no webhook ids to deduplicate): one entry", async () => {
    const { orderId, second } = await paidTwice();
    const entity = { ...rzp.payments.get(second.id) };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => payments.applyCapturedPayment(toPayment(entity))),
    );
    expect(results.map((r) => r.outcome)).toEqual(Array(5).fill("DUPLICATE_PAYMENT_REFUNDED"));
    expect((await orderDoc(orderId)).extraPayments).toHaveLength(1);
    expect(await refundJobs(second.id)).toBe(1);
  });

  it("why the settle guard exists: the unique index does not stop a repeat inside one order", async () => {
    const { orderId, second } = await withExtraPayment();
    const order = await orderDoc(orderId);
    // A unique multikey index separates documents; within one document's array it allows repeats.
    await Order.collection.updateOne(
      { _id: order._id },
      { $push: { extraPayments: order.extraPayments[0] } },
    );
    expect((await orderDoc(orderId)).extraPayments.map((p) => p.providerPaymentId)).toEqual([
      second.id,
      second.id,
    ]);
  });

  it("across orders, the unique index refuses a second order carrying the same extra payment", async () => {
    const a = await withExtraPayment();
    const b = await paidTwice();
    const [extra] = (await orderDoc(a.orderId)).extraPayments;
    const copy = Order.collection.updateOne(
      { _id: (await orderDoc(b.orderId))._id },
      { $push: { extraPayments: extra } },
    );
    await expect(copy).rejects.toMatchObject({ code: 11000 });
    const index = (await Order.collection.indexes()).find((i) => i.name === "uniq_extra_payment");
    expect(index).toMatchObject({
      key: { "extraPayments.providerPaymentId": 1 },
      unique: true,
      partialFilterExpression: { "extraPayments.providerPaymentId": { $exists: true } },
    });
  });
});

describe("its refund: the same forward-only states as an order's own refund", () => {
  it("the refund job records Razorpay's refund; refund.processed completes it; a late refund.failed cannot undo it", async () => {
    rzp.setRefundStatus("pending");
    const { orderId, second } = await withExtraPayment();
    await runOutbox();
    let [extra] = (await orderDoc(orderId)).extraPayments;
    const [made] = rzp.refunds.get(second.id);
    expect(extra.refund).toMatchObject({ status: "PROCESSING", providerRefundId: made.id });

    const done = await deliver(refundWebhook(second, "processed", made.id));
    expect(done.body.outcome).toBe("REFUND_PROCESSED"); // was UNKNOWN_ORDER before MS-7
    [extra] = (await orderDoc(orderId)).extraPayments;
    expect(extra.refund.status).toBe("SUCCEEDED");
    expect(extra.refund.processedAt).toBeInstanceOf(Date);

    await deliver(refundWebhook(second, "failed", made.id));
    expect((await orderDoc(orderId)).extraPayments[0].refund.status).toBe("SUCCEEDED");
    expect((await orderDoc(orderId)).status).toBe("PAID");
  });

  it("an instant refund is SUCCEEDED from the job itself", async () => {
    const { orderId, second } = await withExtraPayment();
    await runOutbox();
    const [extra] = (await orderDoc(orderId)).extraPayments;
    expect(extra.refund).toMatchObject({
      status: "SUCCEEDED",
      providerRefundId: rzp.refunds.get(second.id)[0].id,
    });
  });

  it("refund.failed marks a pending refund FAILED", async () => {
    rzp.setRefundStatus("pending");
    const { orderId, second } = await withExtraPayment();
    await runOutbox();
    const res = await deliver(refundWebhook(second, "failed", rzp.refunds.get(second.id)[0].id));
    expect(res.body.outcome).toBe("REFUND_FAILED");
    expect((await orderDoc(orderId)).extraPayments[0].refund.status).toBe("FAILED");
  });

  it("a refund job that runs out of retries marks it FAILED", async () => {
    const { orderId, second } = await withExtraPayment();
    await OutboxJob.updateOne(
      { dedupeKey: `refund:${second.id}` },
      { $set: { attempts: MAX_ATTEMPTS - 1 } },
    );
    rzp.failNext("POST", /\/refund$/, { status: 500 });
    await runOutbox();
    expect((await OutboxJob.findOne({ dedupeKey: `refund:${second.id}` }).lean()).status).toBe(
      "FAILED",
    );
    expect((await orderDoc(orderId)).extraPayments[0].refund.status).toBe("FAILED");
  });
});

describe("after its job and webhook summaries are deleted (90 days)", () => {
  it("the order still shows the payment and the refund, and replays queue nothing and refund nothing", async () => {
    const { buyer, orderId, second } = await withExtraPayment();
    await runOutbox();
    const refundId = rzp.refunds.get(second.id)[0].id;
    await deliver(refundWebhook(second, "processed", refundId));
    // As if 90 days had passed: the TTL index and the purge have removed both.
    await OutboxJob.deleteMany({});
    await WebhookEvent.deleteMany({});

    const [extra] = (await orderDoc(orderId)).extraPayments;
    expect(extra).toMatchObject({
      providerPaymentId: second.id,
      amountCents: second.amount,
      refund: { status: "SUCCEEDED", providerRefundId: refundId },
    });

    // The callback replayed, and a new webhook delivery for the same payment.
    expect((await confirm(buyer, orderId, second)).body.outcome).toBe("DUPLICATE_PAYMENT_REFUNDED");
    const again = await deliver(rzp.webhook("order.paid", { payment: second }));
    expect(again.body.outcome).toBe("DUPLICATE_PAYMENT_REFUNDED");
    expect(await refundJobs(second.id)).toBe(0); // recorded already: never queued again
    await runOutbox();
    expect(rzp.refunds.get(second.id)).toHaveLength(1);
    expect((await orderDoc(orderId)).extraPayments).toHaveLength(1);
  });
});

describe("support", () => {
  /** An extra payment whose refund Razorpay reported failed. */
  async function failedExtraRefund() {
    rzp.setRefundStatus("pending");
    const t = await withExtraPayment();
    await runOutbox();
    const [made] = rzp.refunds.get(t.second.id);
    made.status = "failed";
    await deliver(refundWebhook(t.second, "failed", made.id));
    expect((await orderDoc(t.orderId)).extraPayments[0].refund.status).toBe("FAILED");
    return t;
  }
  const adminGet = (admin, path) => request(app).get(`${P}${path}`).set(admin.headers);
  const retry = (admin, orderId, body) =>
    request(app)
      .post(`${P}/admin/orders/${orderId}/refund/retry`)
      .set(admin.headers)
      .send({ reason: "Bank fixed the account", ...body });

  it("finds the order by the extra payment's id (also after its job is deleted), filters and counts its failed refund", async () => {
    const { orderId, second } = await failedExtraRefund();
    await OutboxJob.deleteMany({});
    const admin = await userWithAuth("admin");
    const ids = (res) => res.body.items.map((o) => o._id);

    expect(ids(await adminGet(admin, `/admin/orders?q=${second.id}`))).toEqual([orderId]);
    const failed = await adminGet(admin, "/admin/orders?refundStatus=FAILED");
    expect(ids(failed)).toEqual([orderId]);
    expect(failed.body.items[0].extraRefunds).toEqual(["FAILED"]);
    expect(ids(await adminGet(admin, "/admin/orders?refundStatus=PENDING"))).toEqual([]);
    // A payment-id search and a refund state together (two $or clauses).
    expect(ids(await adminGet(admin, `/admin/orders?q=${second.id}&refundStatus=FAILED`))).toEqual([
      orderId,
    ]);
    expect((await adminGet(admin, "/admin/stats")).body.stats.failedRefunds).toBe(1);
    const page = await adminGet(admin, `/admin/orders/${orderId}`);
    expect(page.body.order.extraPayments[0].providerPaymentId).toBe(second.id);
  });

  it("retrying a failed extra refund: the same job, one audit record, exactly one live refund at Razorpay", async () => {
    const { orderId, second } = await failedExtraRefund();
    const admin = await userWithAuth("admin");
    const jobBefore = await OutboxJob.findOne({ dedupeKey: `refund:${second.id}` }).lean();

    const res = await retry(admin, orderId, { paymentId: second.id });
    expect(res.status).toBe(200);
    expect(res.body.order.extraPayments[0].refund.status).toBe("PENDING");
    const jobs = await OutboxJob.find({ dedupeKey: `refund:${second.id}` }).lean();
    expect(jobs.map((j) => [String(j._id), j.status])).toEqual([
      [String(jobBefore._id), "PENDING"],
    ]);
    const audit = await AuditLog.find({ action: "REFUND_RETRIED" }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toMatchObject({ paymentId: second.id, extraPayment: true });

    // Already retried: refused, nothing changes.
    expect((await retry(admin, orderId, { paymentId: second.id })).status).toBe(409);
    expect(await AuditLog.countDocuments({ action: "REFUND_RETRIED" })).toBe(1);

    rzp.setRefundStatus("processed");
    await runOutbox();
    await runOutbox(); // a second pass finds nothing to do
    const live = rzp.refunds.get(second.id).filter((r) => r.status !== "failed");
    expect(live).toHaveLength(1);
    expect((await orderDoc(orderId)).extraPayments[0].refund).toMatchObject({
      status: "SUCCEEDED",
      providerRefundId: live[0].id,
    });
  });

  it("two admins retrying at once: one retry, one refusal", async () => {
    const { orderId, second } = await failedExtraRefund();
    const [a1, a2] = [await userWithAuth("admin"), await userWithAuth("admin")];
    const results = await Promise.all([
      retry(a1, orderId, { paymentId: second.id }),
      retry(a2, orderId, { paymentId: second.id }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await AuditLog.countDocuments({ action: "REFUND_RETRIED" })).toBe(1);
    expect(await refundJobs(second.id)).toBe(1);
  });

  it("a retry after the job was deleted queues one new job for the same payment", async () => {
    const { orderId, second } = await failedExtraRefund();
    await OutboxJob.deleteMany({});
    const admin = await userWithAuth("admin");
    expect((await retry(admin, orderId, { paymentId: second.id })).status).toBe(200);
    expect(await refundJobs(second.id)).toBe(1);
    await runOutbox();
    expect(rzp.refunds.get(second.id).filter((r) => r.status !== "failed")).toHaveLength(1);
  });

  it("a payment that is not on the order is 404; the order's own refund rule is unchanged", async () => {
    const { orderId } = await failedExtraRefund();
    const admin = await userWithAuth("admin");
    expect((await retry(admin, orderId, { paymentId: "pay_NotOnThisOrder1" })).status).toBe(404);
    // No paymentId: the order's own refund, which this PAID order does not have.
    const own = await retry(admin, orderId, {});
    expect(own.status).toBe(409);
    expect(own.body.error.code).toBe("REFUND_NOT_FAILED");
    expect((await retry(admin, orderId, { paymentId: "not-a-payment" })).status).toBe(400);
  });
});

describe("unchanged by an extra payment", () => {
  it("the organizer's analytics and the platform revenue count the order's own payment only", async () => {
    const t = await paidTwice();
    const org = t.ev.org;
    const admin = await userWithAuth("admin");
    const analytics = () =>
      request(app).get(`${P}/events/${t.ev.eventId}/analytics`).set(org.headers);
    const stats = () => request(app).get(`${P}/admin/stats`).set(admin.headers);
    // Everything but the moment it was computed.
    const now = async () => ({ ...(await analytics()).body, generatedAt: null });
    const [a0, s0] = [await now(), (await stats()).body.stats];
    await deliver(rzp.webhook("payment.captured", { payment: t.second }));
    await runOutbox();
    expect(await now()).toEqual(a0);
    expect((await stats()).body.stats.revenueCents).toBe(s0.revenueCents);
  });
});
