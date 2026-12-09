// Phase 9 step 4: graceful shutdown. The real process start (lifecycle.js, as server.js uses it) is
// stopped while an HTTP checkout and an outbox job are still waiting on Razorpay. Both must finish;
// afterwards nothing the API created may still exist: no timer, server, socket, bus listener or
// database connection. Everything opened here is released in afterEach, also when an assertion fails.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createHook } from "node:async_hooks";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { io as ioClient } from "socket.io-client";
import { makeEnv, userWithAuth, createPublishedEvent } from "./helpers.js";
import { createRazorpayMock, RZP } from "./razorpayMock.js";
import { createRazorpay } from "../src/modules/payments/razorpay.js";
import { startApi } from "../src/lifecycle.js";
import { seatEvents } from "../src/lib/seatEvents.js";

// The driver Mongoose ships (not a direct dependency): a separate client that outlives the API's.
const { MongoClient } = mongoose.mongo;

let replSet;
let uri;
beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  uri = replSet.getUri();
});
afterAll(() => replSet.stop());

const cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => {});
});

const envFor = (over = {}) =>
  makeEnv({
    MONGO_URI: uri,
    PORT: "0",
    HOLD_SWEEP_INTERVAL_MS: "250",
    OUTBOX_INTERVAL_MS: "250",
    ...over,
  });
async function start(opts) {
  const api = await startApi(opts);
  cleanups.push(() => api.stop());
  return api;
}

/** Live timers whose creation stack passes through the API's own code (src/), by async id. */
function trackOurTimers() {
  const live = new Map();
  const hook = createHook({
    init(id, type) {
      if (type !== "Timeout") return;
      const stack = new Error().stack.replaceAll("\\", "/");
      if (stack.includes("/apps/api/src/")) live.set(id, stack.split("\n").slice(2, 7).join("\n"));
    },
    destroy(id) {
      live.delete(id);
    },
  });
  hook.enable();
  cleanups.push(async () => hook.disable());
  return { live: () => [...live.values()], disable: () => hook.disable() };
}

const count = (type) => process.getActiveResourcesInfo().filter((t) => t === type).length;
const BUS = ["seats:update", "hold:expired", "order:updated", "user:connections-revoked"];
const listeners = () => BUS.map((e) => seatEvents.listenerCount(e));

/** A Razorpay client whose chosen calls wait for `release()`. */
function slowRazorpay() {
  const rzp = createRazorpayMock();
  const held = [];
  let slow = false;
  const fetch = async (url, init) => {
    if (slow) {
      const call = { url, reached: true };
      held.push(call);
      await new Promise((resolve) => (call.release = resolve));
    }
    return rzp.fetch(url, init);
  };
  return {
    rzp,
    client: createRazorpay({ ...RZP, fetch }),
    slowDown: () => (slow = true),
    held,
    releaseAll: () => held.forEach((c) => c.release?.()),
  };
}

function socketTo(port, headers = {}) {
  const s = ioClient(`http://localhost:${port}`, {
    transports: ["websocket"],
    extraHeaders: headers,
    forceNew: true,
    reconnection: false,
  });
  cleanups.push(async () => s.disconnect());
  return new Promise((resolve, reject) => {
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}
const waitFor = async (check, ms = 5000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("graceful shutdown", () => {
  it("finishes the checkout and the outbox job in flight, then leaves nothing running", async () => {
    const before = {
      servers: count("TCPServerWrap"),
      sockets: count("TCPSocketWrap"),
      listeners: listeners(),
    };
    const timers = trackOurTimers();
    const razorpay = slowRazorpay();
    const mailer = { send: async () => ({}), close() {} };
    const api = await start({ env: envFor(), razorpay: razorpay.client, mailer });
    const http = api.httpServer;

    // A buyer who has opened checkout, and a second buyer about to.
    const ev = await createPublishedEvent(http);
    const b1 = await userWithAuth("user");
    const b2 = await userWithAuth("user");
    const hold = (b, seats) =>
      request(http)
        .post(`/api/v1/events/${ev.eventId}/holds`)
        .set(b.headers)
        .send({ seatIds: seats });
    const o1 = (await hold(b1, ev.seatIds.slice(0, 1))).body.order;
    const co1 = await request(http).post(`/api/v1/orders/${o1._id}/checkout`).set(b1.headers);
    expect(co1.status).toBe(200);
    const o2 = (await hold(b2, ev.seatIds.slice(1, 2))).body.order;

    // Live viewers, one of them signed in.
    const sockets = [
      await socketTo(api.port),
      await socketTo(api.port),
      await socketTo(api.port, { Cookie: `access_token=${b1.headers.Authorization.slice(7)}` }),
    ];
    const dropped = sockets.map((s) => new Promise((r) => s.once("disconnect", r)));

    // From now on Razorpay is slow. An outbox reconcile job (due now) and a checkout start waiting.
    razorpay.slowDown();
    const jobs = new MongoClient(uri);
    cleanups.push(() => jobs.close());
    const outbox = jobs.db().collection("outboxjobs");
    const { insertedId: jobId } = await outbox.insertOne({
      type: "reconcile",
      payload: { providerOrderId: co1.body.checkout.providerOrderId },
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(),
      createdAt: new Date(),
    });
    await waitFor(() => razorpay.held.some((c) => c.url.includes("/payments")));
    const checkout = request(http).post(`/api/v1/orders/${o2._id}/checkout`).set(b2.headers);
    const checkoutDone = checkout.then((r) => r);
    await waitFor(() => razorpay.held.some((c) => c.url.endsWith("/orders")));

    // SIGTERM arrives now.
    const stopped = api.stop();
    // A second signal during the drain joins this shutdown; it must not start another one, which
    // would disconnect the database under the request still in flight.
    expect(api.stop()).toBe(stopped);
    await new Promise((r) => setTimeout(r, 200)); // stop() is waiting on the work in hand
    razorpay.releaseAll();
    const { errors } = await stopped;
    expect(errors).toEqual([]);

    // The in-flight request was answered, the job finished, every client was told to go.
    const res = await checkoutDone;
    expect(res.status).toBe(200);
    expect(res.body.checkout.providerOrderId).toMatch(/^order_/);
    expect((await outbox.findOne({ _id: jobId })).status).toBe("DONE");
    expect(await Promise.all(dropped)).toHaveLength(3);

    // Nothing is left: no new connections, no database, no listeners, no timers, no sockets.
    await expect(fetch(`http://localhost:${api.port}/healthz`)).rejects.toThrow();
    expect(http.listening).toBe(false);
    expect(mongoose.connection.readyState).toBe(0);
    expect(listeners()).toEqual(before.listeners);
    await waitFor(() => timers.live().length === 0).catch(() => {});
    expect(timers.live()).toEqual([]);
    await waitFor(
      () => count("TCPServerWrap") <= before.servers && count("TCPSocketWrap") <= before.sockets,
    ).catch(() => {});
    expect(count("TCPServerWrap")).toBeLessThanOrEqual(before.servers);
    expect(count("TCPSocketWrap")).toBeLessThanOrEqual(before.sockets);

    // A second signal's stop() is the same shutdown, not a second one.
    expect(await api.stop()).toEqual({ errors: [] });
  });

  it("a failing step does not skip the ones after it", async () => {
    const mailer = {
      send: async () => ({}),
      close() {
        throw new Error("SMTP pool already closed");
      },
    };
    const api = await start({ env: envFor(), razorpay: createRazorpayMock().client, mailer });
    const { errors } = await api.stop();
    expect(errors.map((e) => e.message)).toEqual(["SMTP pool already closed"]);
    expect(api.httpServer.listening).toBe(false);
    expect(mongoose.connection.readyState).toBe(0);
  });

  it("a refused production start-up releases the database before failing", async () => {
    const db = new MongoClient(uri);
    cleanups.push(() => db.close());
    const users = db.db().collection("users");
    await users.insertOne({
      email: "staff@demo.test",
      name: "Demo",
      role: "user",
      passwordHash: "x",
    });
    cleanups.push(() => users.deleteOne({ email: "staff@demo.test" }));
    await expect(
      startApi({ env: envFor({ NODE_ENV: "production" }), razorpay: createRazorpayMock().client }),
    ).rejects.toThrow(/demo/i);
    expect(mongoose.connection.readyState).toBe(0);
  });
});

describe("start-up check for the U1 role migration", () => {
  /** A pre-U1 account, written straight to the collection (the schema refuses legacy roles). */
  async function legacyAccount(role) {
    const db = new MongoClient(uri);
    cleanups.push(() => db.close());
    const users = db.db().collection("users");
    const email = `legacy-${role}-${Date.now()}@example.com`;
    await users.insertOne({ email, name: "Legacy", role, passwordHash: "x" });
    cleanups.push(() => users.deleteOne({ email }));
  }

  it("production refuses to start while accounts have pre-U1 roles, and releases the database", async () => {
    await legacyAccount("staff");
    await expect(
      startApi({ env: envFor({ NODE_ENV: "production" }), razorpay: createRazorpayMock().client }),
    ).rejects.toThrow(/Refusing to start: 1 account still has a pre-U1 role.*migrate-roles/);
    expect(mongoose.connection.readyState).toBe(0);
  });

  it("development starts, with a warning that names the migration", async () => {
    await legacyAccount("buyer");
    const warnings = [];
    const logger = { info() {}, error() {}, warn: (m) => warnings.push(m) };
    await start({ env: envFor(), razorpay: createRazorpayMock().client, logger });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/1 account still has a pre-U1 role.*--dry-run.*--apply/);
  });
});
