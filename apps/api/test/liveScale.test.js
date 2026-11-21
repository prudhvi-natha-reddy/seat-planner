// Phase 9 step 4: 1,000 simultaneous live-update connections. One seat change reaches all of them;
// a logout closes exactly that user's connections; and once every client has left, everything the
// server kept per connection is back to zero, and the heap returns to where it was. Clients and
// server are released in afterEach, also when an assertion fails.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createServer } from "node:http";
import v8 from "node:v8";
import vm from "node:vm";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import {
  startDb,
  stopDb,
  buildApp,
  makeEnv,
  userWithAuth,
  openSession,
  createPublishedEvent,
} from "./helpers.js";
import { attachRealtime } from "../src/modules/realtime/realtime.js";

const CONNECTIONS = 1000;
const SIGNED_IN_USERS = 10; // 10 users x 10 tabs/devices each, among the 1,000
const env = makeEnv({
  SOCKET_MAX_CONNECTIONS_PER_IP: "5000",
  SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL: "5000",
});

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");
const heapUsed = () => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};

beforeAll(startDb, 120_000);
afterAll(stopDb);

let clients = [];
let realtime = null;
afterEach(async () => {
  for (const c of clients) c.disconnect();
  clients = [];
  await realtime?.close();
  realtime = null;
});

function connect(url, headers) {
  const s = ioClient(url, {
    transports: ["websocket"],
    extraHeaders: headers,
    forceNew: true,
    reconnection: false,
  });
  clients.push(s);
  return new Promise((resolve, reject) => {
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}
/** Opens `n` connections, `batch` at a time (as a crowd arrives, not all in one tick). */
async function connectMany(url, n, headersFor, batch = 100) {
  const out = [];
  for (let i = 0; i < n; i += batch) {
    const size = Math.min(batch, n - i);
    out.push(
      ...(await Promise.all(
        Array.from({ length: size }, (_, j) => connect(url, headersFor(i + j))),
      )),
    );
  }
  return out;
}
const waitFor = async (check, ms = 10_000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe("1,000 simultaneous connections", () => {
  it("fan-out reaches all of them, logout closes exactly one user's, and nothing is kept after", async () => {
    const app = buildApp();
    const httpServer = createServer(app);
    realtime = attachRealtime(httpServer, { env });
    await new Promise((r) => httpServer.listen(0, r));
    const url = `http://localhost:${httpServer.address().port}`;
    const ev = await createPublishedEvent(app, { rows: 2, seatsPerRow: 10 });

    // 10 users with 10 sessions each (tabs and devices); everyone else anonymous.
    const sessions = [];
    for (let u = 0; u < SIGNED_IN_USERS; u++) {
      const user = await userWithAuth("buyer");
      sessions.push({ user, token: user.headers.Authorization.slice(7) });
      for (let d = 1; d < 10; d++)
        sessions.push({ user, token: (await openSession(user.user)).token });
    }
    const signedIn = sessions.length;

    const heapBefore = heapUsed();
    const startedAt = performance.now();
    const sockets = await connectMany(url, CONNECTIONS, (i) =>
      i < signedIn ? { Cookie: `access_token=${sessions[i].token}` } : {},
    );
    const connectMs = performance.now() - startedAt;
    const joins = await Promise.all(
      sockets.map((s) => s.emitWithAck("event:join", { eventId: ev.eventId })),
    );
    expect(joins.every((j) => j.ok)).toBe(true);
    const peak = realtime.stateSizes();
    expect(peak).toMatchObject({ engineClients: CONNECTIONS, sockets: CONNECTIONS, ipEntries: 1 });
    // Anonymous connections count on the IP; signed-in ones on their account; all on the IP total.
    expect([...realtime.connectionsPerIp().values()]).toEqual([CONNECTIONS - signedIn]);
    expect([...realtime.connectionsPerAccount().values()]).toEqual(Array(SIGNED_IN_USERS).fill(10));
    expect([...realtime.connectionsTotalPerIp().values()]).toEqual([CONNECTIONS]);
    const heapPeak = heapUsed();

    // One hold: every one of the 1,000 viewers hears about it.
    let heard = 0;
    const allHeard = new Promise((resolve) => {
      for (const s of sockets) {
        s.once("seats:update", () => {
          heard += 1;
          if (heard === CONNECTIONS) resolve();
        });
      }
    });
    const buyer = await userWithAuth("buyer");
    const sentAt = performance.now();
    const held = await request(app)
      .post(`/api/v1/events/${ev.eventId}/holds`)
      .set(buyer.headers)
      .send({ seatIds: [ev.seatIds[0]] });
    expect(held.status).toBe(201);
    await allHeard;
    const fanOutMs = performance.now() - sentAt;
    expect(heard).toBe(CONNECTIONS);

    // Logout of the first user (one of their 10 sessions) closes exactly their 10 connections.
    const firstUser = String(sessions[0].user.user._id);
    const theirs = sockets.filter(
      (_, i) => i < signedIn && String(sessions[i].user.user._id) === firstUser,
    );
    expect(theirs).toHaveLength(10);
    const { emitConnectionsRevoked } = await import("../src/lib/seatEvents.js");
    emitConnectionsRevoked(firstUser, "logout");
    await waitFor(() => theirs.every((s) => !s.connected));
    await waitFor(() => realtime.stateSizes().engineClients === CONNECTIONS - 10);
    expect(sockets.filter((s) => s.connected)).toHaveLength(CONNECTIONS - 10);

    // Everyone leaves: every per-connection structure on the server is empty again.
    for (const s of sockets) s.disconnect();
    await waitFor(() => realtime.stateSizes().engineClients === 0);
    await waitFor(() => realtime.stateSizes().rooms === 0);
    expect(realtime.stateSizes()).toEqual({
      engineClients: 0,
      sockets: 0,
      rooms: 0,
      ipEntries: 0,
      accountEntries: 0,
      totalIpEntries: 0,
      handshakesInFlight: 0,
      joinBudgets: 0,
      pendingBatches: 0,
    });
    clients = [];
    sockets.length = 0;
    theirs.length = 0;

    // And the memory comes back (clients and server share this process, so this counts both).
    const heapAfter = heapUsed();
    const grew = heapPeak - heapBefore;
    const kept = heapAfter - heapBefore;
    console.log(
      `1,000 connections: connected in ${Math.round(connectMs)} ms, fan-out to all in ` +
        `${Math.round(fanOutMs)} ms, heap +${(grew / 2 ** 20).toFixed(1)} MB at peak ` +
        `(${Math.round(grew / CONNECTIONS / 1024)} KB per connection, client and server), ` +
        `${(kept / 2 ** 20).toFixed(1)} MB kept after all left`,
    );
    expect(grew).toBeGreaterThan(0);
    expect(kept).toBeLessThan(grew * 0.25); // a leak would keep most of it
  }, 120_000);
});
