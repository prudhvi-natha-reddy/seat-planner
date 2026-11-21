// Agreed retention (MS-5, 2026-11-22): finished outbox jobs and webhook summaries go after 90 days;
// failed jobs stay until resolved; every webhook event id stays forever, so an old Razorpay retry is
// never processed as new; orders and the audit log are not touched.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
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
import { createPaymentsService } from "../src/modules/payments/payments.service.js";
import { purgeWebhookSummaries, WEBHOOK_SUMMARY_RETENTION_DAYS } from "../src/lib/retention.js";
import { WebhookEvent } from "../src/modules/payments/webhookEvent.model.js";
import { ProcessedWebhook } from "../src/modules/payments/processedWebhook.model.js";
import { OutboxJob, DONE_JOB_RETENTION_DAYS } from "../src/modules/outbox/outboxJob.model.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { AuditLog } from "../src/modules/admin/auditLog.model.js";
import { redactEmails, runOutboxOnce } from "../src/modules/outbox/outbox.js";

const DAY = 86_400_000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);
let rzp;
let app;
beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  app = buildApp({
    razorpay: rzp.client,
    payments: createPaymentsService({ razorpay: rzp.client, env }),
  });
});
afterAll(stopDb);
beforeEach(clearDb);

const deliver = ({ body, headers }) =>
  request(app).post("/api/v1/webhooks/razorpay").set(headers).send(body);

/** A buyer's order, through Razorpay checkout, and the webhook that pays it. */
async function paidByWebhook() {
  const ev = await createPublishedEvent(app);
  const buyer = await userWithAuth("buyer");
  const held = await request(app)
    .post(`/api/v1/events/${ev.eventId}/holds`)
    .set(buyer.headers)
    .send({ seatIds: ev.seatIds.slice(0, 2) });
  const co = await request(app)
    .post(`/api/v1/orders/${held.body.order._id}/checkout`)
    .set(buyer.headers);
  const delivery = rzp.webhook("payment.captured", {
    payment: rzp.pay(co.body.checkout.providerOrderId),
  });
  expect((await deliver(delivery)).body.outcome).toBe("PAID");
  return { orderId: held.body.order._id, delivery };
}

describe("webhook summaries: 90 days, event ids forever", () => {
  it("each processed event gets a permanent record with nothing but its id and time", async () => {
    const { delivery } = await paidByWebhook();
    const record = await mongoose.connection.db
      .collection("processedwebhooks")
      .findOne({ _id: delivery.eventId });
    expect(Object.keys(record).sort()).toEqual(["_id", "createdAt"]);
  });

  it("an old summary is purged; a retry of that event is still a duplicate and changes nothing", async () => {
    const { orderId, delivery } = await paidByWebhook();
    await WebhookEvent.updateMany(
      {},
      { $set: { processedAt: daysAgo(WEBHOOK_SUMMARY_RETENTION_DAYS + 1) } },
    );
    const recent = rzp.webhook("payment.failed", {
      payment: rzp.pay(rzp.orders.keys().next().value, { status: "failed" }),
    });
    await deliver(recent); // a recent summary, which must stay

    expect(await purgeWebhookSummaries()).toBe(1);
    expect(await WebhookEvent.countDocuments({ providerEventId: delivery.eventId })).toBe(0);
    expect(await WebhookEvent.countDocuments({ providerEventId: recent.eventId })).toBe(1);
    expect(await ProcessedWebhook.exists({ _id: delivery.eventId })).toBeTruthy();

    // Razorpay retries the old event (months later): recognised, not applied again.
    const retry = await deliver(delivery);
    expect(retry.status).toBe(200);
    expect(retry.body.outcome).toBe("DUPLICATE");
    expect(await Ticket.countDocuments({ orderId, isLive: true })).toBe(2);
    expect(await OutboxJob.countDocuments({ type: "email" })).toBe(1);
    expect(await WebhookEvent.countDocuments({ providerEventId: delivery.eventId })).toBe(0);
  });

  it("a summary written before permanent records existed: still a duplicate before and after the purge", async () => {
    const { delivery } = await paidByWebhook();
    // As a database from before this step: the summary, but no permanent record.
    await ProcessedWebhook.deleteMany({});
    await WebhookEvent.updateMany({}, { $set: { processedAt: daysAgo(200) } });
    expect((await deliver(delivery)).body.outcome).toBe("DUPLICATE");
    expect(await purgeWebhookSummaries()).toBe(1);
    expect(await ProcessedWebhook.exists({ _id: delivery.eventId })).toBeTruthy();
    expect((await deliver(delivery)).body.outcome).toBe("DUPLICATE");
  });

  it("a summary is never deleted while its event id is not recorded", async () => {
    await paidByWebhook();
    await ProcessedWebhook.deleteMany({});
    await WebhookEvent.updateMany({}, { $set: { processedAt: daysAgo(200) } });
    vi.spyOn(ProcessedWebhook, "bulkWrite").mockRejectedValueOnce(
      new Error("primary stepped down"),
    );
    await expect(purgeWebhookSummaries()).rejects.toThrow(/stepped down/);
    expect(await WebhookEvent.countDocuments()).toBe(1);
    vi.restoreAllMocks();
  });

  it("orders and the audit log are not touched (separate financial-records policy)", async () => {
    const { orderId } = await paidByWebhook();
    const before = await Order.findById(orderId).lean();
    await AuditLog.collection.insertOne({
      actorId: new mongoose.Types.ObjectId(),
      action: "ORDER_REFUNDED",
      targetType: "order",
      targetId: before._id,
      reason: "x",
      at: daysAgo(400),
    });
    await WebhookEvent.updateMany({}, { $set: { processedAt: daysAgo(400) } });
    await purgeWebhookSummaries();
    expect(await Order.findById(orderId).lean()).toEqual(before);
    expect(await AuditLog.countDocuments()).toBe(1);
  });
});

describe("outbox jobs: DONE after 90 days, FAILED until resolved", () => {
  it("the TTL index removes only DONE jobs past 90 days (MongoDB's own TTL monitor)", async () => {
    const admin = mongoose.connection.db.admin();
    const { was } = await admin.command({ setParameter: 1, ttlMonitorSleepSecs: 1 });
    try {
      const job = (status, doneAt, key) => ({
        type: "email",
        payload: { kind: "tickets", orderId: key },
        dedupeKey: key,
        status,
        attempts: 1,
        nextAttemptAt: daysAgo(200),
        doneAt,
      });
      await OutboxJob.collection.insertMany([
        job("DONE", daysAgo(DONE_JOB_RETENTION_DAYS + 1), "old-done"),
        job("DONE", daysAgo(10), "recent-done"),
        job("FAILED", null, "old-failed"),
        job("FAILED", daysAgo(300), "failed-with-a-date"), // never deleted while FAILED
        job("PENDING", null, "pending"),
      ]);
      const left = async () =>
        (await OutboxJob.find({}, { dedupeKey: 1 }).lean()).map((j) => j.dedupeKey).sort();
      const until = Date.now() + 15_000;
      while ((await left()).includes("old-done") && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(await left()).toEqual(["failed-with-a-date", "old-failed", "pending", "recent-done"]);
    } finally {
      await admin.command({ setParameter: 1, ttlMonitorSleepSecs: was ?? 60 });
    }
  });

  it("the index is exactly as agreed: doneAt + 90 days, DONE jobs only", async () => {
    const ttl = (await OutboxJob.collection.indexes()).find((i) => i.name === "ttl_done_jobs");
    expect(ttl).toMatchObject({
      key: { doneAt: 1 },
      expireAfterSeconds: 90 * 86_400,
      partialFilterExpression: { status: "DONE" },
    });
  });

  it("a failed job's stored error keeps the reason but not the recipient's address", async () => {
    await OutboxJob.create({
      type: "email",
      payload: { kind: "tickets", orderId: "x" },
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(),
    });
    const handlers = {
      email: async () => {
        throw new Error("550 5.1.1 <buyer@example.com>: Recipient address rejected");
      },
    };
    await runOutboxOnce({ handlers });
    const job = await OutboxJob.findOne({}).lean();
    expect(job.lastError).toBe("550 5.1.1 <<email>>: Recipient address rejected");
  });

  it("the redaction itself", () => {
    expect(redactEmails("550 5.1.1 <buyer.name+x@example.co.in>: Recipient address rejected")).toBe(
      "550 5.1.1 <<email>>: Recipient address rejected",
    );
  });
});
