// Phase 9 step 3: every query the API runs reads through an index, and hot paths never sort in
// memory. The flows below drive the real routes and services (browse, sign in, hold, pay by
// callback and by webhook, refund, reconcile, outbox, scan, organizer, admin) while Mongoose's debug
// hook records each query; MongoDB is then asked how it would plan each one.
//
// Not tied to one plan shape (agreed clarification 7): the check walks the whole winning plan and
// asks only "is there a COLLSCAN?" and "is there a SORT?", whatever MongoDB nests around them.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { startDb, stopDb, buildApp, env, userWithAuth, createPublishedEvent } from "./helpers.js";
import { createRazorpayMock } from "./razorpayMock.js";
import { recordQueries, explainQuery, summarize } from "./queryPlans.js";
import { createPaymentsService } from "../src/modules/payments/payments.service.js";
import { createOutboxHandlers } from "../src/modules/outbox/outbox.handlers.js";
import { runOutboxOnce } from "../src/modules/outbox/outbox.js";
import { sweepExpiredHolds } from "../src/modules/holds/holds.service.js";
import { liveSessionUser } from "../src/modules/auth/auth.service.js";
import { loadSeatStatuses } from "../src/modules/seats/seats.service.js";
import { purgeWebhookSummaries } from "../src/lib/retention.js";
import { SUPERSEDED_INDEXES, ensureIndexes } from "../src/lib/db.js";
import { Order } from "../src/modules/orders/order.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";

/**
 * Collection scans that are accepted (docs/security-review.md, PF-6): support's free-text search by
 * name, email or organization is a case-insensitive substring match, which no B-tree index can
 * answer. Admin-only, rate of use tiny, one page at a time.
 */
const isAcceptedScan = (q) =>
  ["users", "organizerapplications"].includes(q.collection) && hasRegex(q.filter);

/** True if any value in the filter is a regular expression (JS or BSON). */
function hasRegex(value) {
  if (value instanceof RegExp || value?._bsontype === "BSONRegExp") return true;
  if (value && typeof value === "object") return Object.values(value).some(hasRegex);
  return false;
}

/**
 * In-memory sorts that are accepted because the set being sorted is small by construction:
 * one event's price tiers, one event's staff (at most 50), one staff member's assigned events,
 * one order's webhooks and outbox jobs.
 */
const BOUNDED_SORTS = [
  (q) => q.collection === "sections" && "eventId" in (q.filter ?? {}),
  (q) => q.collection === "eventstaffs" && "eventId" in (q.filter ?? {}),
  (q) => q.collection === "events" && q.filter?._id?.$in !== undefined,
  (q) => q.collection === "webhookevents" && "providerOrderId" in (q.filter ?? {}),
  (q) => q.collection === "outboxjobs" && Array.isArray(q.filter?.$or),
  // Support search by Razorpay order id (unique: at most one order) or payment id (its order, and
  // any duplicate-payment refunds linked to it).
  (q) => q.collection === "orders" && q.filter?.providerOrderId?.$type === "string",
  (q) => q.collection === "orders" && JSON.stringify(q.filter ?? {}).includes("providerPaymentId"),
];

const P = "/api/v1";
let app;
let rzp;
let payments;
let recorded;
let plans;

beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  payments = createPaymentsService({ razorpay: rzp.client, env });
  app = buildApp({ razorpay: rzp.client, payments });
  recorded = await recordQueries(everyFlow);
  plans = [];
  for (const q of recorded) plans.push({ q, ...summarize(await explainQuery(q)) });
}, 120_000);
afterAll(stopDb);

const describeQuery = (p) =>
  `${p.q.collection} ${JSON.stringify(p.q.filter ?? p.q.pipeline)}` +
  `${p.q.sort ? ` sort ${JSON.stringify(p.q.sort)}` : ""} (${p.q.from}) -> ${p.stages.join(" > ")}`;

describe("query plans", () => {
  it("recorded the queries of every flow (so the checks below cover something)", () => {
    const collections = new Set(recorded.map((q) => q.collection));
    for (const c of [
      "users",
      "refreshtokens",
      "events",
      "sections",
      "seats",
      "seatholds",
      "orders",
      "tickets",
      "webhookevents",
      "outboxjobs",
      "scanlogs",
      "eventstaffs",
      "auditlogs",
      "organizerapplications",
      "purchasecounts",
    ]) {
      expect(collections.has(c), c).toBe(true);
    }
    expect(recorded.length).toBeGreaterThan(80);
  });

  it("no query scans a whole collection (except support's free-text search)", () => {
    const scans = plans.filter((p) => p.collscan && !isAcceptedScan(p.q)).map(describeQuery);
    expect(scans.join("\n")).toBe("");
  });

  it("no query sorts in memory (except small sets bounded by design)", () => {
    const sorts = plans
      .filter((p) => p.blockingSort && !BOUNDED_SORTS.some((ok) => ok(p.q)))
      .map(describeQuery);
    expect(sorts.join("\n")).toBe("");
  });

  it("the hot paths are among the checked queries", () => {
    const has = (collection, test) => recorded.some((q) => q.collection === collection && test(q));
    // Webhook, callback and reconcile find the order by Razorpay's id.
    expect(has("orders", (q) => q.filter?.providerOrderId?.$type === "string")).toBe(true);
    // The outbox upsert by dedupe key, inside the payment transactions.
    expect(has("outboxjobs", (q) => q.filter?.dedupeKey?.$type === "string")).toBe(true);
    // Refund webhooks find the order by the refunded payment.
    expect(has("orders", (q) => q.filter?.["refund.providerPaymentId"] !== undefined)).toBe(true);
    // Public seat map in seat order; public event list in date order.
    expect(has("seats", (q) => q.sort?.y === 1)).toBe(true);
    expect(has("events", (q) => q.filter?.status === "published" && q.sort)).toBe(true);
    // The live-update handshake's session check.
    expect(has("refreshtokens", (q) => "familyId" in (q.filter ?? {}))).toBe(true);
  });
});

/** Every index the app's schemas declare: { collection, name, keys, options }. */
const declaredIndexes = () =>
  Object.values(mongoose.models).flatMap((m) =>
    m.schema.indexes().map(([keys, options]) => ({
      collection: m.collection.collectionName,
      name:
        options.name ??
        Object.entries(keys)
          .map(([k, v]) => `${k}_${v}`)
          .join("_"),
      keys,
      options,
    })),
  );
const usedBy = (collection, name) =>
  plans.filter((p) => p.q.collection === collection && p.indexNames.includes(name));

describe("index design (agreed clarifications 7 and 9)", () => {
  it("`_id` ends an index only where a list sorts by { field, _id } through that index", () => {
    const withTiebreak = declaredIndexes().filter((i) => {
      const keys = Object.keys(i.keys);
      return keys.length > 1 && keys.at(-1) === "_id";
    });
    expect(withTiebreak.length).toBeGreaterThanOrEqual(12);
    const unjustified = withTiebreak
      .filter((i) => !usedBy(i.collection, i.name).some((p) => p.q.sort && "_id" in p.q.sort))
      .map((i) => `${i.collection}.${i.name}`);
    expect(unjustified).toEqual([]);
  });

  /**
   * Partial indexes that only enforce uniqueness: no query is meant to read through them, the
   * database just refuses a second document. Every other partial index must be used by a real
   * query, which proves the query's predicate falls inside the index's filter.
   */
  const CONSTRAINT_ONLY = {
    uniq_pending_application: "one PENDING application per user (insert refused)",
    uniq_active_hold_per_user_event: "one active hold per user per event (insert refused)",
  };
  it("every partial index is used by the queries it is for (the predicates match its filter)", () => {
    // TTL indexes are read by MongoDB's TTL monitor, not by queries (retention.test.js covers them).
    const partial = declaredIndexes().filter(
      (i) => i.options.partialFilterExpression && i.options.expireAfterSeconds === undefined,
    );
    expect(partial.length).toBeGreaterThanOrEqual(10);
    const unused = partial
      .filter((i) => !CONSTRAINT_ONLY[i.name] && usedBy(i.collection, i.name).length === 0)
      .map((i) => `${i.collection}.${i.name} ${JSON.stringify(i.options.partialFilterExpression)}`);
    expect(unused).toEqual([]);
  });

  it("the per-request session check reads { familyId, endedAt } (an ended session: no fetches)", () => {
    expect(
      usedBy("refreshtokens", "familyId_1_endedAt_1").some((p) => "endedAt" in (p.q.filter ?? {})),
    ).toBe(true);
  });

  it("the organizer Dashboard's upcoming events read only that organizer's events (Upgrade U2, D9)", () => {
    // Without { organizerId, startsAt, _id } MongoDB can still avoid an in-memory sort by merging
    // the public { status, startsAt, _id } ranges, but it then reads every organizer's upcoming
    // events to find this one's. So the check names the index.
    const upcoming = plans.filter(
      (p) =>
        p.q.collection === "events" && "organizerId" in (p.q.filter ?? {}) && p.q.sort?.startsAt,
    );
    expect(upcoming.length).toBeGreaterThan(0);
    for (const p of upcoming) expect(p.indexNames).toEqual(["organizerId_1_startsAt_1__id_1"]);
  });

  it("the payment lookups read their own partial index, by name", () => {
    const via = (collection, name, test) =>
      usedBy(collection, name).some((p) => test(p.q.filter ?? {}));
    expect(via("orders", "uniq_provider_order", (f) => f.providerOrderId?.$type === "string")).toBe(
      true,
    );
    expect(via("outboxjobs", "uniq_outbox_dedupe", (f) => f.dedupeKey?.$type === "string")).toBe(
      true,
    );
    expect(
      via(
        "orders",
        "refund.providerPaymentId_1",
        (f) => f["refund.providerPaymentId"]?.$type === "string",
      ),
    ).toBe(true);
  });

  it("extra payments (MS-7): refund webhooks read their unique index; support's refund filter reads its list index in order", () => {
    expect(
      usedBy("orders", "uniq_extra_payment").some(
        (p) => typeof p.q.filter?.["extraPayments.providerPaymentId"] === "string",
      ),
    ).toBe(true);
    expect(
      usedBy("orders", "extraPayments.refund.status_1_createdAt_-1__id_-1").some(
        (p) => p.q.sort && "_id" in p.q.sort,
      ),
    ).toBe(true);
  });
});

describe("superseded indexes", () => {
  it("are dropped at start-up, after their replacements exist", async () => {
    const events = mongoose.connection.db.collection("events");
    await events.createIndex({ status: 1, startsAt: 1 }); // as built before this step
    await ensureIndexes();
    const names = (await events.indexes()).map((i) => i.name);
    expect(names).toContain("status_1_startsAt_1__id_1");
    expect(names).not.toContain("status_1_startsAt_1");
    // None of the dropped ones is unique (a unique index is a guarantee, never "superseded").
    for (const [collection, dropped] of Object.entries(SUPERSEDED_INDEXES)) {
      const specs = await mongoose.connection.db.collection(collection).indexes();
      for (const name of dropped)
        expect(
          specs.find((i) => i.name === name),
          name,
        ).toBeUndefined();
    }
  });
});

/** Everything a day of traffic does, through the real routes where there is one. */
async function everyFlow() {
  const api = (method, path, headers = {}) => request(app)[method](`${P}${path}`).set(headers);

  // Organizer builds and publishes an event (sections, seat map, publish), adds staff.
  const ev = await createPublishedEvent(app, { rows: 3, seatsPerRow: 10, title: "Rock night" });
  const org = ev.org;
  const staff = await userWithAuth("user");
  await api("post", `/events/${ev.eventId}/staff`, org.headers).send({ email: staff.user.email });
  await api("get", `/events/${ev.eventId}/staff`, org.headers);
  await api("get", "/me/events", org.headers);
  await api("get", `/events/${ev.eventId}/analytics`, org.headers);
  await api("get", "/me/organizer/summary", org.headers); // Upgrade U2 (D9)

  // Public browsing.
  await api("get", "/events");
  await api("get", "/events?q=rock");
  await api("get", `/events/${ev.eventId}`);
  await api("get", `/events/${ev.eventId}/seats`);
  await loadSeatStatuses(ev.eventId);

  // Sign-up, login, refresh, /me, logout, and the live-update handshake's session check.
  const reg = await api("post", "/auth/register").send({
    email: "flow@example.com",
    password: "a-long-password",
    name: "Flow",
  });
  const jar = reg.headers["set-cookie"].map((c) => c.split(";")[0]).join("; ");
  const csrf = jar.match(/csrf_token=([^;]+)/)[1];
  const cookies = { Cookie: jar, "X-CSRF-Token": csrf };
  await api("post", "/auth/login").send({ email: "flow@example.com", password: "a-long-password" });
  await api("get", "/me", cookies);
  await api("post", "/auth/refresh", cookies);
  const buyer = await userWithAuth("user");
  await liveSessionUser({ id: String(buyer.user._id), sid: buyer.sid });
  await api("post", "/auth/logout", cookies);

  // Hold, read, release, hold again, checkout, pay by Checkout callback; tickets and QR.
  const hold = (b, seats, key) =>
    api("post", `/events/${ev.eventId}/holds`, {
      ...b.headers,
      ...(key ? { "Idempotency-Key": key } : {}),
    }).send({
      seatIds: seats,
    });
  const h1 = await hold(buyer, ev.seatIds.slice(0, 2), "flow-key-0001");
  await hold(buyer, ev.seatIds.slice(0, 2), "flow-key-0001"); // idempotent replay
  await api("get", `/orders/${h1.body.order._id}`, buyer.headers);
  await api("delete", `/orders/${h1.body.order._id}/hold`, buyer.headers);
  const h2 = await hold(buyer, ev.seatIds.slice(0, 2));
  const co = await api("post", `/orders/${h2.body.order._id}/checkout`, buyer.headers);
  const paid = rzp.pay(co.body.checkout.providerOrderId);
  await api("post", `/orders/${h2.body.order._id}/payment`, buyer.headers).send(
    rzp.checkoutResponse(paid),
  );
  const mine = await api("get", "/me/tickets", buyer.headers);
  await api("get", `/tickets/${mine.body.tickets[0]._id}/qr`, buyer.headers);

  // A second buyer pays through a webhook (and its duplicate); a third hold expires and is swept.
  const b2 = await userWithAuth("user");
  const h3 = await hold(b2, ev.seatIds.slice(2, 3));
  const co3 = await api("post", `/orders/${h3.body.order._id}/checkout`, b2.headers);
  const p3 = rzp.pay(co3.body.checkout.providerOrderId);
  const delivery = rzp.webhook("payment.captured", { payment: p3 });
  for (let i = 0; i < 2; i++) {
    await request(app).post(`${P}/webhooks/razorpay`).set(delivery.headers).send(delivery.body);
  }
  const b3 = await userWithAuth("user");
  const h4 = await hold(b3, ev.seatIds.slice(3, 4));
  const past = new Date(Date.now() - 1000);
  await Order.updateOne({ _id: h4.body.order._id }, { holdExpiresAt: past });
  await SeatHold.updateMany({ orderId: h4.body.order._id }, { expiresAt: past });
  await sweepExpiredHolds();
  await payments.reconcile(co3.body.checkout.providerOrderId);

  // Gate: assignments, scans (valid, used, forged), history.
  const { qrPayloadFor } = await import("../src/modules/tickets/tickets.service.js");
  await api("get", "/me/assignments", staff.headers);
  const payload = qrPayloadFor(mine.body.tickets[0]._id, env);
  for (const p of [payload, payload, "forged"]) {
    await api("post", "/scan", staff.headers).send({ eventId: ev.eventId, payload: p });
  }
  await api("get", "/me/scans", staff.headers);
  await api("get", `/me/scans?eventId=${ev.eventId}`, staff.headers);

  // Organizer application and the admin desk: stats, lists with and without filters, searches,
  // order detail, role change, approval, support refund, the refund webhook, the outbox.
  const admin = await userWithAuth("admin");
  const applicant = await userWithAuth("user");
  const app1 = await api("post", "/me/organizer-application", applicant.headers).send({
    organization: "Flow Shows",
    message: "We run monthly shows in town.",
  });
  await api("get", "/me/organizer-application", applicant.headers);
  for (const path of [
    "/admin/stats",
    "/admin/users",
    "/admin/users?role=user",
    "/admin/users?q=flow",
    "/admin/applications",
    "/admin/applications?status=PENDING",
    "/admin/orders",
    "/admin/orders?status=PAID",
    "/admin/orders?status=PAID&page=2",
    "/admin/orders?refundStatus=PENDING",
    `/admin/orders?q=${h2.body.order._id}`,
    `/admin/orders?q=${co.body.checkout.providerOrderId}`,
    `/admin/orders?q=${paid.id}`,
    "/admin/orders?q=flow@example.com",
    "/admin/orders?q=Flow",
    `/admin/orders/${h2.body.order._id}`,
    "/admin/audit",
    "/admin/audit?action=ROLE_CHANGED",
    "/admin/events", // Upgrade U2 (D10): every status, latest date first
    "/admin/events?status=published",
    "/admin/events?page=2&limit=1",
  ]) {
    await api("get", path, admin.headers);
  }
  await api("post", `/admin/applications/${app1.body.application._id}/approve`, admin.headers).send(
    {
      reason: "Verified organization",
    },
  );
  await api("patch", `/admin/users/${b3.user._id}/role`, admin.headers).send({
    role: "organizer",
    reason: "Runs the Saturday shows",
  });
  await api("post", `/admin/orders/${h3.body.order._id}/refund`, admin.headers).send({
    reason: "Customer asked",
  });
  const { handlers, onFailed } = createOutboxHandlers({
    razorpay: rzp.client,
    mailer: { send: async () => ({}), close() {} },
    env,
    payments,
  });
  await runOutboxOnce({ handlers, onFailed });
  const refund = {
    id: "rfnd_flow0000001",
    entity: "refund",
    amount: p3.amount,
    payment_id: p3.id,
    status: "processed",
  };
  const rw = rzp.webhook("refund.processed", { refund, payment: p3 });
  await request(app).post(`${P}/webhooks/razorpay`).set(rw.headers).send(rw.body);
  await api("get", `/admin/orders/${h3.body.order._id}`, admin.headers);

  // An extra payment on the first buyer's paid order (MS-7): recorded on the order, its refund made,
  // reported failed, found, filtered and counted by support, and retried.
  rzp.setRefundStatus("pending");
  const extra = rzp.pay(co.body.checkout.providerOrderId);
  const xd = rzp.webhook("payment.captured", { payment: extra });
  await request(app).post(`${P}/webhooks/razorpay`).set(xd.headers).send(xd.body);
  await runOutboxOnce({ handlers, onFailed });
  rzp.refunds.get(extra.id)[0].status = "failed";
  const xr = rzp.webhook("refund.failed", {
    refund: { ...rzp.refunds.get(extra.id)[0] },
    payment: extra,
  });
  await request(app).post(`${P}/webhooks/razorpay`).set(xr.headers).send(xr.body);
  for (const path of [
    `/admin/orders?q=${extra.id}`,
    "/admin/orders?refundStatus=FAILED",
    `/admin/orders?q=${extra.id}&refundStatus=FAILED`,
    "/admin/stats",
    `/admin/orders/${h2.body.order._id}`,
  ]) {
    await api("get", path, admin.headers);
  }
  await api("post", `/admin/orders/${h2.body.order._id}/refund/retry`, admin.headers).send({
    reason: "Bank fixed the account",
    paymentId: extra.id,
  });
  rzp.setRefundStatus("processed");
  await runOutboxOnce({ handlers, onFailed });
  await api("get", `/admin/audit?actorId=${admin.user._id}`, admin.headers);

  // Retention: the purge of webhook summaries past 90 days (here, none are that old).
  await purgeWebhookSummaries();
  await api("get", `/admin/audit?targetType=order&targetId=${h3.body.order._id}`, admin.headers);
}
