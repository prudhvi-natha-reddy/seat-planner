// Before/after numbers for the Phase 9 step 3 query fixes, measured, not estimated.
// Usage: pnpm --filter @ticketing/api query-bench
// Loads production-like volumes into a throwaway in-memory MongoDB with the app's indexes, then runs
// each query the old way and the new way and reports MongoDB's own execution stats: documents and
// index keys examined, whether it sorted in memory, and the median time of 25 runs.
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { ensureIndexes } from "../src/lib/db.js";
import { summarize } from "./queryPlans.js";

await import("../src/app.js"); // registers every model
const { ObjectId } = mongoose.Types;
const N = { orders: 50_000, jobs: 50_000, events: 2_000, seats: 5_000, webhooks: 50_000 };

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(replSet.getUri());
await ensureIndexes();
const db = mongoose.connection.db;
const day = 86_400_000;
const t0 = Date.now() - 365 * day;

async function load(collection, n, make) {
  for (let i = 0; i < n; i += 5000) {
    const batch = [];
    for (let j = i; j < Math.min(n, i + 5000); j++) batch.push(make(j));
    await db.collection(collection).insertMany(batch, { ordered: false });
  }
}
const statuses = ["PAID", "PAID", "PAID", "EXPIRED", "CANCELLED", "REFUNDED"];
await load("orders", N.orders, (i) => ({
  userId: new ObjectId(),
  eventId: new ObjectId(),
  status: statuses[i % statuses.length],
  providerOrderId: `order_bench${i}`,
  createdAt: new Date(t0 + i * 600_000),
  ...(i % statuses.length < 3 ? { payment: { providerPaymentId: `pay_bench${i}` } } : {}),
}));
await load("outboxjobs", N.jobs, (i) => ({
  type: "email",
  payload: { kind: "tickets", orderId: String(new ObjectId()) },
  dedupeKey: `email:tickets:${i}`,
  status: "DONE",
  attempts: 1,
  nextAttemptAt: new Date(t0),
  createdAt: new Date(t0 + i * 600_000),
}));
await load("events", N.events, (i) => ({
  organizerId: new ObjectId(),
  title: `Show ${i}`,
  venue: "Hall",
  status: i % 4 === 0 ? "draft" : "published",
  startsAt: new Date(t0 + i * day),
  createdAt: new Date(t0),
}));
const showId = new ObjectId();
await load("seats", N.seats, (i) => ({
  eventId: showId,
  sectionId: new ObjectId(),
  rowLabel: `R${Math.floor(i / 100)}`,
  seatNumber: i % 100,
  x: i % 100,
  y: Math.floor(i / 100),
}));
// A second event's seats, so the seat map query has neighbours to skip.
await load("seats", N.seats, (i) => ({
  eventId: new ObjectId(),
  sectionId: new ObjectId(),
  rowLabel: `R${Math.floor(i / 100)}`,
  seatNumber: i % 100,
  x: i % 100,
  y: Math.floor(i / 100),
}));

/** Execution stats for one find, plus the median wall time of 25 runs. */
async function measure(collection, filter, { sort, limit, hint, skip } = {}) {
  const cursor = () => {
    let c = db.collection(collection).find(filter);
    if (sort) c = c.sort(sort);
    if (skip) c = c.skip(skip);
    if (limit) c = c.limit(limit);
    if (hint) c = c.hint(hint);
    return c;
  };
  const stats = await cursor().explain("executionStats");
  const times = [];
  for (let i = 0; i < 25; i++) {
    const t = performance.now();
    await cursor().toArray();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const s = stats.executionStats;
  return {
    docs: s.totalDocsExamined,
    keys: s.totalKeysExamined,
    sortInMemory: summarize(stats).blockingSort,
    ms: Number(times[12].toFixed(2)),
  };
}

await load("webhookevents", N.orders, (i) => ({
  providerEventId: `evt_bench${i}`,
  event: "payment.captured",
  providerOrderId: `order_bench${i}`,
  providerPaymentId: `pay_bench${i}`,
  outcome: "PAID",
  processedAt: new Date(t0 + i * 600_000),
}));
const jobOrderId = (await db.collection("outboxjobs").findOne({}, { skip: 42_424 })).payload
  .orderId;
// Two sessions with a week of rotations each (one refresh token per 15 minutes: ~670).
const userId = new ObjectId();
const openFamily = "family-open";
const endedFamily = "family-ended";
for (const [familyId, ended] of [
  [openFamily, false],
  [endedFamily, true],
]) {
  await load("refreshtokens", 670, (i) => ({
    userId,
    familyId,
    tokenHash: `${familyId}-${i}`,
    expiresAt: new Date(Date.now() + 7 * day),
    revokedAt: i < 669 || ended ? new Date() : null,
    endedAt: ended ? new Date() : null,
  }));
}
const sessionQuery = (familyId) => ({
  familyId,
  endedAt: null,
  userId,
  expiresAt: { $gt: new Date() },
});

const typed = (v) => ({ $eq: v, $type: "string" });
const cases = [
  [
    "Webhook / callback: order by Razorpay id",
    () => measure("orders", { providerOrderId: "order_bench42424" }),
    () => measure("orders", { providerOrderId: typed("order_bench42424") }),
  ],
  [
    "Outbox upsert: job by dedupe key",
    () => measure("outboxjobs", { dedupeKey: "email:tickets:42424" }),
    () => measure("outboxjobs", { dedupeKey: typed("email:tickets:42424") }),
  ],
  [
    "Public seat map: 5,000 seats in seat order",
    () =>
      measure(
        "seats",
        { eventId: showId },
        { sort: { y: 1, x: 1 }, hint: "eventId_1_rowLabel_1_seatNumber_1" },
      ),
    () => measure("seats", { eventId: showId }, { sort: { y: 1, x: 1 } }),
  ],
  [
    "Public event list: page 1 of published, by date",
    () =>
      measure(
        "events",
        { status: "published" },
        { sort: { startsAt: 1, _id: 1 }, limit: 20, hint: { status: 1, startsAt: 1 } },
      ),
    () => measure("events", { status: "published" }, { sort: { startsAt: 1, _id: 1 }, limit: 20 }),
  ],
  [
    "Admin orders: PAID, newest first, page 1",
    () =>
      measure(
        "orders",
        { status: "PAID" },
        { sort: { createdAt: -1, _id: -1 }, limit: 20, hint: { status: 1, holdExpiresAt: 1 } },
      ),
    () => measure("orders", { status: "PAID" }, { sort: { createdAt: -1, _id: -1 }, limit: 20 }),
  ],
  [
    "Support search by payment id (orders)",
    () =>
      measure("orders", { "payment.providerPaymentId": "pay_bench42420" }, { hint: { _id: 1 } }),
    () => measure("orders", { "payment.providerPaymentId": "pay_bench42420" }),
  ],
  [
    "Support order page: the order's webhooks",
    () => measure("webhookevents", { providerOrderId: "order_bench42424" }, { hint: { _id: 1 } }),
    () => measure("webhookevents", { providerOrderId: "order_bench42424" }),
  ],
  [
    "Support order page: the order's outbox jobs",
    () => measure("outboxjobs", { "payload.orderId": jobOrderId }, { hint: { _id: 1 } }),
    () => measure("outboxjobs", { "payload.orderId": jobOrderId }),
  ],
  [
    "Session check, open session (670 tokens in its family)",
    () => measure("refreshtokens", sessionQuery(openFamily), { limit: 1, hint: { familyId: 1 } }),
    () => measure("refreshtokens", sessionQuery(openFamily), { limit: 1 }),
  ],
  [
    "Session check, ENDED session (670 tokens in its family)",
    () => measure("refreshtokens", sessionQuery(endedFamily), { limit: 1, hint: { familyId: 1 } }),
    () => measure("refreshtokens", sessionQuery(endedFamily), { limit: 1 }),
  ],
];

// The old indexes the "before" runs hint at (dropped by the app since this step).
await db.collection("events").createIndex({ status: 1, startsAt: 1 });
await db.collection("refreshtokens").createIndex({ familyId: 1 });

const rows = [];
for (const [name, before, after] of cases)
  rows.push({ name, before: await before(), after: await after() });
const fmt = (r) =>
  `${r.docs} docs, ${r.keys} keys${r.sortInMemory ? ", in-memory sort" : ""}, ${r.ms} ms`;
console.log(
  `Volumes: ${JSON.stringify(N)}; MongoDB ${(await db.admin().serverInfo()).version}, ${process.platform}`,
);
for (const r of rows)
  console.log(`\n${r.name}\n  before: ${fmt(r.before)}\n  after:  ${fmt(r.after)}`);

// ---- What the indexes cost: writes and storage, orders before and after Phase 9 -----------------
// The same 50,000 orders inserted, then 10,000 status changes, into a collection with the index set
// orders had before step 3, and into one with today's set.
const BEFORE_STEP3 = [
  [
    { providerOrderId: 1 },
    { unique: true, partialFilterExpression: { providerOrderId: { $type: "string" } } },
  ],
  [
    { "refund.providerPaymentId": 1 },
    { partialFilterExpression: { "refund.providerPaymentId": { $type: "string" } } },
  ],
  [
    { userId: 1, idempotencyKey: 1 },
    { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
  ],
  [
    { userId: 1, eventId: 1 },
    {
      unique: true,
      partialFilterExpression: { status: { $in: ["PENDING", "PAYMENT_IN_PROGRESS"] } },
    },
  ],
  [{ eventId: 1, status: 1 }, {}],
  [{ userId: 1, createdAt: -1 }, {}],
  [{ createdAt: -1 }, {}],
  [
    { "refund.status": 1, createdAt: -1 },
    { partialFilterExpression: { "refund.status": { $type: "string" } } },
  ],
  [{ status: 1, holdExpiresAt: 1 }, {}],
];
const NOW = (await db.collection("orders").indexes())
  .filter((i) => i.name !== "_id_")
  .map((index) => {
    const options = { ...index };
    for (const field of ["key", "name", "v"]) delete options[field];
    return [index.key, options];
  });
async function writeCost(label, indexes) {
  const coll = db.collection(`orders_${label}`);
  for (const [key, options] of indexes) await coll.createIndex(key, options);
  const docs = (
    await db
      .collection("orders")
      .find({}, { projection: { _id: 0 } })
      .toArray()
  ).map((d) => ({ ...d, _id: new ObjectId() }));
  let t = performance.now();
  for (let i = 0; i < docs.length; i += 1000) await coll.insertMany(docs.slice(i, i + 1000));
  const insertMs = performance.now() - t;
  const ids = docs.slice(0, 10_000).map((d) => d._id);
  t = performance.now();
  for (let i = 0; i < ids.length; i += 100) {
    await Promise.all(
      ids
        .slice(i, i + 100)
        .map((_id) =>
          coll.updateOne({ _id }, { $set: { status: "REFUNDED", "refund.status": "PENDING" } }),
        ),
    );
  }
  const updateMs = performance.now() - t;
  await db.admin().command({ fsync: 1 }); // checkpoint, so the sizes below are on-disk sizes
  const stats = (await db.command({ collStats: coll.collectionName })) ?? {};
  return {
    indexes: indexes.length + 1,
    insertMs: Math.round(insertMs),
    updateMs: Math.round(updateMs),
    indexMB: (stats.totalIndexSize / 2 ** 20).toFixed(1),
    dataMB: (stats.size / 2 ** 20).toFixed(1),
    sizes: stats.indexSizes,
  };
}
const before = await writeCost("before", BEFORE_STEP3);
const after = await writeCost("after", NOW);
console.log(
  `\nOrders, writes and storage (50,000 inserts in batches of 1,000; 10,000 status updates):\n` +
    `  before step 3: ${before.indexes} indexes, insert ${before.insertMs} ms, update ${before.updateMs} ms, ` +
    `indexes ${before.indexMB} MB (data ${before.dataMB} MB)\n` +
    `  now:           ${after.indexes} indexes, insert ${after.insertMs} ms, update ${after.updateMs} ms, ` +
    `indexes ${after.indexMB} MB (data ${after.dataMB} MB)`,
);
console.log("  index sizes now (KB):");
for (const [name, bytes] of Object.entries(after.sizes))
  console.log(`    ${name}: ${Math.round(bytes / 1024)}`);
await db.admin().command({ fsync: 1 });
const other = async (c) => {
  const st = await db.command({ collStats: c });
  return Object.entries(st.indexSizes)
    .map(([n, b]) => `${c}.${n} ${Math.round(b / 1024)} KB`)
    .join(", ");
};
console.log(`  ${await other("seats")}`);
console.log(`  ${await other("webhookevents")}`);
console.log(`  ${await other("outboxjobs")}`);
console.log(`  ${await other("refreshtokens")}`);

await mongoose.disconnect();
await replSet.stop();
