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
import { withTransaction } from "../src/lib/db.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import {
  enqueue,
  runOutboxOnce,
  backoffMs,
  MAX_ATTEMPTS,
  PermanentJobError,
} from "../src/modules/outbox/outbox.js";
import { createOutboxHandlers } from "../src/modules/outbox/outbox.handlers.js";
import { escapeHtml } from "../src/modules/tickets/emails.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const add = (job) => withTransaction((session) => enqueue(session, job));
const jobs = () => OutboxJob.find().lean();

describe("enqueue (inside the caller's transaction)", () => {
  it("exists only if the transaction commits", async () => {
    await expect(
      withTransaction(async (session) => {
        await enqueue(session, { type: "email", payload: { kind: "tickets" } });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await jobs()).toHaveLength(0);
  });

  it("a dedupeKey enqueues once, even from parallel transactions, without aborting them", async () => {
    const job = { type: "refund", payload: { paymentId: "pay_1" }, dedupeKey: "refund:pay_1" };
    await Promise.all(Array.from({ length: 5 }, () => add(job)));
    expect(await jobs()).toHaveLength(1);
  });
});

describe("runOutboxOnce", () => {
  it("runs due jobs and marks them DONE", async () => {
    await add({ type: "email", payload: { n: 1 } });
    await add({ type: "email", payload: { n: 2 } });
    const email = vi.fn(async () => {});
    expect(await runOutboxOnce({ handlers: { email } })).toBe(2);
    expect(email.mock.calls.map(([payload]) => payload.n)).toEqual([1, 2]);
    expect((await jobs()).every((j) => j.status === "DONE" && j.doneAt)).toBe(true);
  });

  it("a failure is retried later with backoff, not straight away", async () => {
    await add({ type: "email", payload: {} });
    const email = vi.fn().mockRejectedValueOnce(new Error("smtp down"));
    const before = Date.now();
    expect(await runOutboxOnce({ handlers: { email } })).toBe(0);
    const [job] = await jobs();
    expect(job).toMatchObject({ status: "PENDING", attempts: 1, lastError: "smtp down" });
    expect(job.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + backoffMs(1));
    expect(await runOutboxOnce({ handlers: { email } })).toBe(0); // not due yet
    expect(email).toHaveBeenCalledTimes(1);

    await OutboxJob.updateOne({ _id: job._id }, { nextAttemptAt: new Date() }); // time passes
    expect(await runOutboxOnce({ handlers: { email } })).toBe(1);
  });

  it("gives up after MAX_ATTEMPTS (FAILED + onFailed), and at once on a permanent error", async () => {
    await add({ type: "email", payload: { which: "flaky" } });
    await add({ type: "email", payload: { which: "bad" } });
    await OutboxJob.updateOne({ "payload.which": "flaky" }, { attempts: MAX_ATTEMPTS - 1 });
    const onFailed = vi.fn(async () => {});
    const email = async ({ which }) => {
      throw which === "bad" ? new PermanentJobError("no such order") : new Error("still down");
    };
    await runOutboxOnce({ handlers: { email }, onFailed });
    const all = await jobs();
    expect(all.map((j) => j.status)).toEqual(["FAILED", "FAILED"]);
    expect(onFailed).toHaveBeenCalledTimes(2);
  });

  it("unknown job types fail permanently instead of looping", async () => {
    await OutboxJob.create({ type: "email", payload: {}, nextAttemptAt: new Date() });
    await runOutboxOnce({ handlers: {} });
    expect((await jobs())[0].status).toBe("FAILED");
  });

  it("two workers in parallel never run the same job twice", async () => {
    for (let n = 0; n < 20; n++) await add({ type: "email", payload: { n } });
    const seen = [];
    const email = async ({ n }) => {
      seen.push(n);
      await new Promise((r) => setTimeout(r, 5));
    };
    await Promise.all([
      runOutboxOnce({ handlers: { email } }),
      runOutboxOnce({ handlers: { email } }),
    ]);
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, n) => n));
  });

  it("a job whose worker died is picked up again after the lease", async () => {
    await add({ type: "email", payload: {} });
    // A worker claimed it (lease pushed nextAttemptAt out) and then crashed.
    await OutboxJob.updateOne({}, { attempts: 1, nextAttemptAt: new Date(Date.now() + 60_000) });
    const email = vi.fn(async () => {});
    expect(await runOutboxOnce({ handlers: { email } })).toBe(0);
    await OutboxJob.updateOne({}, { nextAttemptAt: new Date(Date.now() - 1) }); // lease over
    expect(await runOutboxOnce({ handlers: { email } })).toBe(1);
  });
});

describe("refund handler", () => {
  it("never refunds twice, even if the job runs again after Razorpay accepted it", async () => {
    const rzp = createRazorpayMock();
    const { handlers } = createOutboxHandlers({ razorpay: rzp.client, mailer: null, env });
    const order = (await rzp.client.createOrder({ amountCents: 5000, receipt: "r1" })).id;
    const payment = rzp.pay(order);
    const job = { _id: new mongoose.Types.ObjectId() };
    const payload = { orderId: null, paymentId: payment.id, amountCents: 5000, reason: "X" };

    await handlers.refund(payload, job);
    await handlers.refund(payload, job); // the "crash before DONE" retry
    expect(rzp.refunds.get(payment.id)).toHaveLength(1);
    expect(rzp.calls.filter((c) => c.path.endsWith("/refund"))).toHaveLength(1);
  });

  it("does nothing if the payment was already refunded by hand in the dashboard", async () => {
    const rzp = createRazorpayMock();
    const { handlers } = createOutboxHandlers({ razorpay: rzp.client, mailer: null, env });
    const order = (await rzp.client.createOrder({ amountCents: 5000, receipt: "r2" })).id;
    const payment = rzp.pay(order);
    await rzp.client.createRefund(payment.id, { amountCents: 5000 }); // the manual refund
    const payload = { orderId: null, paymentId: payment.id, amountCents: 5000, reason: "X" };
    await handlers.refund(payload, { _id: new mongoose.Types.ObjectId() });
    expect(rzp.refunds.get(payment.id)).toHaveLength(1);
  });
});

describe("tickets email", () => {
  it("one inline QR image per seat; organizer text is escaped", async () => {
    const rzp = createRazorpayMock();
    const app = buildApp({ razorpay: rzp.client });
    const sent = [];
    const mailer = { send: async (m) => (sent.push(m), {}) };
    const { handlers } = createOutboxHandlers({ razorpay: rzp.client, mailer, env });

    const ev = await createPublishedEvent(app, { title: "<img src=x onerror=alert(1)> Live" });
    const buyer = await userWithAuth("buyer");
    const post = (path, body) => request(app).post(`/api/v1${path}`).set(buyer.headers).send(body);
    const { order } = (
      await post(`/events/${ev.eventId}/holds`, { seatIds: ev.seatIds.slice(0, 2) })
    ).body;
    const { checkout } = (await post(`/orders/${order._id}/checkout`)).body;
    const payment = rzp.pay(checkout.providerOrderId);
    await post(`/orders/${order._id}/payment`, rzp.checkoutResponse(payment));

    await runOutboxOnce({ handlers });
    expect(sent).toHaveLength(1);
    const [mail] = sent;
    expect(mail.to).toBe(buyer.user.email);
    expect(mail.attachments).toHaveLength(2);
    for (const a of mail.attachments) {
      expect(a.content.subarray(0, 8)).toEqual(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"));
      expect(mail.html).toContain(`cid:${a.cid}`);
    }
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).toContain(escapeHtml("<img src=x onerror=alert(1)> Live"));
    expect(mail.text).toMatch(/Row A · Seat 1/);
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});
