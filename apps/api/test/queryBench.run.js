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
const N = { orders: 50_000, jobs: 50_000, events: 2_000, seats: 5_000 };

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
];

// The old indexes the "before" runs hint at (dropped by the app since this step).
await db.collection("events").createIndex({ status: 1, startsAt: 1 });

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
await mongoose.disconnect();
await replSet.stop();
