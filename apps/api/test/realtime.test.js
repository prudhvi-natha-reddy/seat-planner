import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { createServer } from "node:http";
import request from "supertest";
import jwt from "jsonwebtoken";
import { io as ioClient } from "socket.io-client";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  makeEnv,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { attachRealtime } from "../src/modules/realtime/realtime.js";
import { emitSeatChanges, emitOrderUpdated, seatEvents } from "../src/lib/seatEvents.js";
import { sweepExpiredHolds } from "../src/modules/holds/holds.service.js";
import { Order } from "../src/modules/orders/order.model.js";
import { SeatHold } from "../src/modules/holds/seatHold.model.js";

const ALLOWED_ORIGIN = "http://localhost:5173";
const env = makeEnv({ CORS_ORIGIN: ALLOWED_ORIGIN, RATE_LIMIT_SOCKET_JOINS: "6" });

let app;
let httpServer;
let realtime;
let url;
beforeAll(async () => {
  await startDb();
  app = buildApp();
  httpServer = createServer(app);
  realtime = attachRealtime(httpServer, { env });
  await new Promise((resolve) => httpServer.listen(0, resolve));
  url = `http://localhost:${httpServer.address().port}`;
});
afterAll(async () => {
  await realtime.close();
  await stopDb();
});
beforeEach(clearDb);

const sockets = [];
afterEach(() => {
  sockets.forEach((s) => s.disconnect());
  sockets.length = 0;
});

/** A real Socket.io client. `headers` stand in for what a browser sends (Cookie, Origin). */
function connect(headers = {}, target = url) {
  const socket = ioClient(target, {
    transports: ["websocket"],
    extraHeaders: headers,
    forceNew: true,
    reconnection: false,
  });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}
const join = (socket, eventId) => socket.emitWithAck("event:join", { eventId });

/** Resolves with the next `name` message, or fails after `ms`. */
const next = (socket, name, ms = 2000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${name}" within ${ms} ms`)), ms);
    socket.once(name, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
/** Collects every `name` message for `ms` (to prove something did NOT arrive). */
const collect = (socket, name, ms = 300) =>
  new Promise((resolve) => {
    const got = [];
    const on = (p) => got.push(p);
    socket.on(name, on);
    setTimeout(() => {
      socket.off(name, on);
      resolve(got);
    }, ms);
  });

const bearerToCookie = (headers) => ({ Cookie: `access_token=${headers.Authorization.slice(7)}` });
const hold = (headers, eventId, seatIds) =>
  request(app).post(`/api/v1/events/${eventId}/holds`).set(headers).send({ seatIds });

describe("live seat updates", () => {
  it("a viewer sees another buyer's hold in under a second, then the release", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const viewer = await connect(); // anonymous: public seat maps need no login
    expect(await join(viewer, eventId)).toEqual({ ok: true, statuses: {} });
    const buyer = await userWithAuth("buyer");

    const update = next(viewer, "seats:update");
    const sentAt = performance.now();
    const res = await hold(buyer.headers, eventId, [seatIds[0], seatIds[1]]);
    expect(res.status).toBe(201);
    const msg = await update;
    const latency = performance.now() - sentAt;

    expect(msg).toEqual({
      eventId,
      changes: [
        { seatId: seatIds[0], status: "held" },
        { seatId: seatIds[1], status: "held" },
      ],
    });
    expect(latency).toBeLessThan(1000); // the Phase 6 "done" bar; typically ~batch interval

    const freed = next(viewer, "seats:update");
    await request(app).delete(`/api/v1/orders/${res.body.order._id}/hold`).set(buyer.headers);
    expect((await freed).changes).toEqual([
      { seatId: seatIds[0], status: "available" },
      { seatId: seatIds[1], status: "available" },
    ]);
  });

  it("batches a burst into one message per event, newest status per seat", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const viewer = await connect();
    await join(viewer, eventId);

    const messages = collect(viewer, "seats:update", 400);
    emitSeatChanges(eventId, [seatIds[0]], "held");
    emitSeatChanges(eventId, [seatIds[1]], "held");
    emitSeatChanges(eventId, [seatIds[0]], "available");

    expect(await messages).toEqual([
      {
        eventId,
        changes: [
          { seatId: seatIds[0], status: "available" },
          { seatId: seatIds[1], status: "held" },
        ],
      },
    ]);
  });

  it("only viewers of that event get its updates; joining another event leaves the first", async () => {
    const a = await createPublishedEvent(app);
    const b = await createPublishedEvent(app);
    const viewer = await connect();
    await join(viewer, a.eventId);
    await join(viewer, b.eventId);

    const got = collect(viewer, "seats:update", 400);
    emitSeatChanges(a.eventId, [a.seatIds[0]], "held");
    emitSeatChanges(b.eventId, [b.seatIds[0]], "held");
    expect((await got).map((m) => m.eventId)).toEqual([b.eventId]);
  });

  it("event:leave stops updates", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const viewer = await connect();
    await join(viewer, eventId);
    viewer.emit("event:leave", { eventId });
    await join(viewer, "000000000000000000000000").catch(() => {}); // round-trip: leave is processed

    const got = collect(viewer, "seats:update", 300);
    emitSeatChanges(eventId, [seatIds[0]], "held");
    expect(await got).toEqual([]);
  });

  it("a slow join that is overtaken by a newer one does not take effect", async () => {
    const a = await createPublishedEvent(app);
    const b = await createPublishedEvent(app);
    const viewer = await connect();
    const [first, second] = await Promise.all([join(viewer, a.eventId), join(viewer, b.eventId)]);
    expect(first).toEqual({ ok: false, code: "SUPERSEDED" });
    expect(second).toEqual({ ok: true, statuses: {} });

    const got = collect(viewer, "seats:update", 400);
    emitSeatChanges(a.eventId, [a.seatIds[0]], "held");
    emitSeatChanges(b.eventId, [b.seatIds[0]], "held");
    expect((await got).map((m) => m.eventId)).toEqual([b.eventId]);
  });
});

describe("joining a room is checked", () => {
  it("rejects ids that are not events, and other organizers' drafts", async () => {
    const owner = await userWithAuth("organizer");
    const draft = (
      await request(app)
        .post("/api/v1/events")
        .set(owner.headers)
        .send({
          title: "Draft",
          venue: "Hall",
          startsAt: new Date(Date.now() + 9e8),
          salesOpenAt: new Date(Date.now() - 9e7),
          salesCloseAt: new Date(Date.now() + 8e8),
        })
    ).body.event;

    const anon = await connect();
    expect(await join(anon, "not-an-id")).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await join(anon, { $gt: "" })).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await anon.emitWithAck("event:join", "bare-string")).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(await anon.emitWithAck("event:join", null)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await join(anon, "000000000000000000000000")).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await join(anon, draft._id)).toEqual({ ok: false, code: "NOT_FOUND" });

    const ownerSocket = await connect(bearerToCookie(owner.headers));
    expect(await join(ownerSocket, draft._id)).toEqual({ ok: true, statuses: {} });
  });

  it("rate-limits joins per socket (each costs a database read)", async () => {
    const a = await createPublishedEvent(app);
    const b = await createPublishedEvent(app);
    const viewer = await connect();
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await join(viewer, i % 2 ? b.eventId : a.eventId));
    expect(results.slice(0, 6).every((r) => r.ok)).toBe(true);
    expect(results[6]).toEqual({ ok: false, code: "RATE_LIMITED" });
  });

  it("the join reply is the resync: current held seats, read after joining", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const buyer = await userWithAuth("buyer");
    await hold(buyer.headers, eventId, [seatIds[2], seatIds[3]]);
    const viewer = await connect();
    expect(await join(viewer, eventId)).toEqual({
      ok: true,
      statuses: { [seatIds[2]]: "held", [seatIds[3]]: "held" }, // only unavailable seats are listed
    });
  });

  it("closes the connection on an oversized message", async () => {
    const viewer = await connect();
    const closed = next(viewer, "disconnect");
    viewer.emit("event:join", "x".repeat(10_000));
    expect(await closed).toBeTruthy();
  });
});

describe("private hold:expired", () => {
  it("reaches only the hold's owner, not other buyers or anonymous viewers", async () => {
    const { eventId, seatIds } = await createPublishedEvent(app);
    const owner = await userWithAuth("buyer");
    const other = await userWithAuth("buyer");
    const ownerSocket = await connect(bearerToCookie(owner.headers)); // the browser path: cookie
    const otherSocket = await connect(other.headers); // the API-client path: Bearer header
    const anon = await connect();
    await join(otherSocket, eventId);
    await join(anon, eventId);

    const order = (await hold(owner.headers, eventId, [seatIds[0]])).body.order;
    const past = new Date(Date.now() - 1000);
    await Order.updateOne({ _id: order._id }, { holdExpiresAt: past });
    await SeatHold.updateMany({ orderId: order._id }, { expiresAt: past });

    const mine = next(ownerSocket, "hold:expired");
    const leakedOther = collect(otherSocket, "hold:expired", 500);
    const leakedAnon = collect(anon, "hold:expired", 500);
    const seatFreed = next(anon, "seats:update"); // public side of the same expiry
    expect(await sweepExpiredHolds()).toBe(1);

    expect(await mine).toEqual({ orderId: order._id });
    expect(await leakedOther).toEqual([]);
    expect(await leakedAnon).toEqual([]);
    expect((await seatFreed).changes).toContainEqual({ seatId: seatIds[0], status: "available" });
  });

  it("order:updated (paid or refunded) reaches only the order's owner", async () => {
    const owner = await userWithAuth("buyer");
    const other = await userWithAuth("buyer");
    const ownerSocket = await connect(bearerToCookie(owner.headers));
    const otherSocket = await connect(other.headers);
    const anon = await connect();
    const mine = next(ownerSocket, "order:updated");
    const leaked = [
      collect(otherSocket, "order:updated", 400),
      collect(anon, "order:updated", 400),
    ];
    emitOrderUpdated(owner.user._id, "665f1c2e9b1e8a0012345678", "PAID");
    expect(await mine).toEqual({ orderId: "665f1c2e9b1e8a0012345678", status: "PAID" });
    expect(await Promise.all(leaked)).toEqual([[], []]);
  });

  it("an expired token connects anonymously and is told to refresh", async () => {
    const buyer = await userWithAuth("buyer");
    const expired = jwt.sign(
      { role: "buyer", exp: Math.floor(Date.now() / 1000) - 60 },
      env.JWT_ACCESS_SECRET,
      { subject: String(buyer.user._id) },
    );
    const socket = ioClient(url, {
      transports: ["websocket"],
      extraHeaders: { Cookie: `access_token=${expired}` },
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    await next(socket, "auth:expired"); // sent right after connect

    const got = collect(socket, "hold:expired", 300);
    seatEvents.emit("hold:expired", { userId: String(buyer.user._id), orderId: "x" });
    expect(await got).toEqual([]); // not in the user's private room
  });
});

describe("handshake origin check (cross-site WebSocket hijacking)", () => {
  it("accepts the app's origin and clients without one", async () => {
    await expect(connect({ Origin: ALLOWED_ORIGIN })).resolves.toBeTruthy();
    await expect(connect()).resolves.toBeTruthy();
  });

  it("refuses other origins", async () => {
    await expect(connect({ Origin: "https://evil.example" })).rejects.toThrow();
  });
});

describe("shutdown", () => {
  it("close() disconnects sockets and removes its bus listeners", async () => {
    const before = seatEvents.listenerCount("seats:update");
    const beforeExpired = seatEvents.listenerCount("hold:expired");
    const beforeOrder = seatEvents.listenerCount("order:updated");
    const server = createServer(app);
    const rt = attachRealtime(server, { env });
    await new Promise((resolve) => server.listen(0, resolve));
    expect(seatEvents.listenerCount("seats:update")).toBe(before + 1);

    const socket = await connect({}, `http://localhost:${server.address().port}`);
    const dropped = next(socket, "disconnect");
    await rt.close();
    expect(await dropped).toBeTruthy();
    expect(seatEvents.listenerCount("seats:update")).toBe(before);
    expect(seatEvents.listenerCount("hold:expired")).toBe(beforeExpired);
    expect(seatEvents.listenerCount("order:updated")).toBe(beforeOrder);
    expect(server.listening).toBe(false);
  });
});
