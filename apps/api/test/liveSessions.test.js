// Phase 9: live-update connections follow the session. Logout and role changes close every
// connection the user has (several tabs, several devices); reconnecting uses the current session and
// permissions; a per-IP cap on open connections. Every socket and server opened here is released in
// afterEach, also when an assertion fails.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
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
  env,
  userWithAuth,
  openSession,
} from "./helpers.js";
import { attachRealtime } from "../src/modules/realtime/realtime.js";
import { emitOrderUpdated } from "../src/lib/seatEvents.js";
import { RefreshToken } from "../src/modules/auth/refreshToken.model.js";

const P = "/api/v1";
beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const servers = [];
const sockets = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sockets.splice(0)) s.disconnect();
  for (const rt of servers.splice(0)) await rt.close();
});

/** API + Socket.io on one port, like server.js. */
async function startServer(overrides = {}) {
  const app = buildApp({ env: overrides });
  const httpServer = createServer(app);
  const realtime = attachRealtime(httpServer, { env: makeEnv(overrides) });
  servers.push(realtime);
  await new Promise((resolve) => httpServer.listen(0, resolve));
  return { app, realtime, url: `http://localhost:${httpServer.address().port}` };
}

function open(url, headers = {}, { reconnection = false, transports = ["websocket"] } = {}) {
  const socket = ioClient(url, { transports, extraHeaders: headers, forceNew: true, reconnection });
  sockets.push(socket);
  return socket;
}
/** A connected client, or a rejection with the connect_error. */
const connect = (url, headers, opts) =>
  new Promise((resolve, reject) => {
    const socket = open(url, headers, opts);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
const once = (socket, name, ms = 2000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no "${name}" within ${ms} ms`)), ms);
    socket.once(name, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
const quietFor = (socket, name, ms = 300) =>
  new Promise((resolve) => {
    const got = [];
    const on = (p) => got.push(p);
    socket.on(name, on);
    setTimeout(() => {
      socket.off(name, on);
      resolve(got);
    }, ms);
  });
/** Who the server thinks each connected socket is: socket id -> { id, role } | null. */
const identities = async (realtime) =>
  new Map((await realtime.io.fetchSockets()).map((s) => [s.id, s.data.user]));

/** A browser session: cookies from a real login, as the browser would send them. */
function session(res) {
  const cookies = res.headers["set-cookie"].map((c) => c.split(";")[0]);
  const csrf = cookies.find((c) => c.startsWith("csrf_token=")).split("=")[1];
  const access = cookies.find((c) => c.startsWith("access_token="));
  return {
    user: res.body.user,
    cookie: cookies.join("; "),
    socketHeaders: { Cookie: access }, // the socket handshake gets only the access cookie
    csrf,
  };
}
async function signUp(app, email) {
  const res = await request(app)
    .post(`${P}/auth/register`)
    .send({ email, password: "a-long-password", name: "Sam" });
  expect(res.status).toBe(201);
  return session(res);
}
async function logIn(app, email) {
  const res = await request(app)
    .post(`${P}/auth/login`)
    .send({ email, password: "a-long-password" });
  expect(res.status).toBe(200);
  return session(res);
}
const logOut = (app, s) =>
  request(app).post(`${P}/auth/logout`).set("Cookie", s.cookie).set("X-CSRF-Token", s.csrf);

describe("logout closes every connection of that user", () => {
  it("all tabs on all devices are closed; other users' connections stay open", async () => {
    const { app, url } = await startServer();
    const laptop = await signUp(app, "sam@example.com");
    const phone = await logIn(app, "sam@example.com"); // a second device: its own session
    const someoneElse = await signUp(app, "kim@example.com");

    const samSockets = [
      await connect(url, laptop.socketHeaders),
      await connect(url, laptop.socketHeaders),
      await connect(url, phone.socketHeaders),
      await connect(url, phone.socketHeaders),
    ];
    const kim = await connect(url, someoneElse.socketHeaders);
    const closed = samSockets.map((s) => once(s, "disconnect"));

    expect((await logOut(app, laptop)).status).toBe(204);
    expect(await Promise.all(closed)).toHaveLength(4);
    expect(samSockets.every((s) => !s.connected)).toBe(true);
    expect(kim.connected).toBe(true);
    expect(await quietFor(kim, "disconnect")).toEqual([]);
  });

  it("reconnecting uses the current session: the other device is itself, the logged-out one anonymous", async () => {
    const { app, url, realtime } = await startServer();
    const laptop = await signUp(app, "sam@example.com");
    const phone = await logIn(app, "sam@example.com");
    const before = [
      await connect(url, laptop.socketHeaders),
      await connect(url, phone.socketHeaders),
    ];
    const closed = before.map((s) => once(s, "disconnect"));
    await logOut(app, laptop);
    await Promise.all(closed);

    // The phone's session is still open: it reconnects as Sam and gets Sam's private messages.
    const phoneAgain = await connect(url, phone.socketHeaders);
    // The laptop's access token has not expired yet, but its session has ended: anonymous.
    const laptopAgain = open(url, laptop.socketHeaders);
    expect(await once(laptopAgain, "auth:expired")).toBeUndefined();

    const ids = await identities(realtime);
    expect(ids.get(phoneAgain.id)).toEqual({ id: phone.user.id, role: "user" });
    expect(ids.get(laptopAgain.id)).toBeNull();
    const phoneGets = once(phoneAgain, "order:updated");
    const laptopGets = quietFor(laptopAgain, "order:updated");
    emitOrderUpdated(phone.user.id, "64b000000000000000000001", "PAID");
    expect(await phoneGets).toEqual({ orderId: "64b000000000000000000001", status: "PAID" });
    expect(await laptopGets).toEqual([]);
  });

  it("a client that reconnects after the server closes it (as the web app does) is itself again", async () => {
    const { app, url, realtime } = await startServer();
    const laptop = await signUp(app, "sam@example.com");
    const phone = await logIn(app, "sam@example.com");
    const phoneSocket = open(url, phone.socketHeaders, { reconnection: true });
    await once(phoneSocket, "connect");
    const firstId = phoneSocket.id;
    // apps/web/src/api/socket.js: Socket.io does not reconnect after a server-side disconnect by
    // itself, so the web app does, and the new handshake decides who it is.
    phoneSocket.on("disconnect", (reason) => {
      if (reason === "io server disconnect") phoneSocket.connect();
    });

    const dropped = once(phoneSocket, "disconnect");
    await logOut(app, laptop);
    expect(await dropped).toBe("io server disconnect");
    await once(phoneSocket, "connect");
    expect(phoneSocket.id).not.toBe(firstId);
    expect((await identities(realtime)).get(phoneSocket.id)).toEqual({
      id: phone.user.id,
      role: "user",
    });
  });
});

describe("role changes close every connection; the reconnect has the new permissions", () => {
  it("an admin's role change: closed on every device, and the old token reconnects with the new role", async () => {
    const { app, url, realtime } = await startServer();
    const admin = await userWithAuth("admin");
    const sam = await signUp(app, "sam@example.com");
    const samPhone = await logIn(app, "sam@example.com");
    const open3 = [
      await connect(url, sam.socketHeaders),
      await connect(url, sam.socketHeaders),
      await connect(url, samPhone.socketHeaders),
    ];
    const closed = open3.map((s) => once(s, "disconnect"));

    const res = await request(app)
      .patch(`${P}/admin/users/${sam.user.id}/role`)
      .set(admin.headers)
      .send({ role: "organizer", reason: "Runs the Saturday shows" });
    expect(res.status).toBe(200);
    await Promise.all(closed);

    // Same access cookie (its token still says "user"): the handshake reads the role now held.
    const again = await connect(url, sam.socketHeaders);
    expect((await identities(realtime)).get(again.id)).toEqual({
      id: sam.user.id,
      role: "organizer",
    });
  });

  it("approving an organizer application closes the applicant's connections", async () => {
    const { app, url, realtime } = await startServer();
    const admin = await userWithAuth("admin");
    const sam = await signUp(app, "sam@example.com");
    const applied = await request(app)
      .post(`${P}/me/organizer-application`)
      .set("Cookie", sam.cookie)
      .set("X-CSRF-Token", sam.csrf)
      .send({ organization: "Sam's Shows", message: "We run monthly comedy nights." });
    expect(applied.status).toBe(201);
    const socket = await connect(url, sam.socketHeaders);
    const closed = once(socket, "disconnect");

    const res = await request(app)
      .post(`${P}/admin/applications/${applied.body.application._id}/approve`)
      .set(admin.headers)
      .send({ reason: "Verified organization" });
    expect(res.status).toBe(200);
    await closed;
    const again = await connect(url, sam.socketHeaders);
    expect((await identities(realtime)).get(again.id).role).toBe("organizer");
  });

  it("rejecting an application changes no role and closes nothing", async () => {
    const { app, url } = await startServer();
    const admin = await userWithAuth("admin");
    const sam = await signUp(app, "sam@example.com");
    const applied = await request(app)
      .post(`${P}/me/organizer-application`)
      .set("Cookie", sam.cookie)
      .set("X-CSRF-Token", sam.csrf)
      .send({ organization: "Sam's Shows", message: "We run monthly comedy nights." });
    const socket = await connect(url, sam.socketHeaders);
    await request(app)
      .post(`${P}/admin/applications/${applied.body.application._id}/reject`)
      .set(admin.headers)
      .send({ reason: "Not enough detail" });
    expect(await quietFor(socket, "disconnect")).toEqual([]);
  });
});

describe("the handshake checks the session in the database", () => {
  it("a replayed refresh token ends the session: connections close and reconnect anonymously", async () => {
    const { app, url, realtime } = await startServer();
    const sam = await signUp(app, "sam@example.com");
    const socket = await connect(url, sam.socketHeaders);
    const closed = once(socket, "disconnect");
    const refresh = (cookie) =>
      request(app).post(`${P}/auth/refresh`).set("Cookie", cookie).set("X-CSRF-Token", sam.csrf);
    expect((await refresh(sam.cookie)).status).toBe(200); // rotates: the old token is now spent
    expect((await refresh(sam.cookie)).status).toBe(401); // replayed: treated as stolen
    await closed;
    const again = open(url, sam.socketHeaders);
    await once(again, "auth:expired");
    expect((await identities(realtime)).get(again.id)).toBeNull();
  });

  it("a rotation (the normal refresh) does not count as an ended session", async () => {
    const { app, url, realtime } = await startServer();
    const sam = await signUp(app, "sam@example.com");
    const socket = await connect(url, sam.socketHeaders);
    const res = await request(app)
      .post(`${P}/auth/refresh`)
      .set("Cookie", sam.cookie)
      .set("X-CSRF-Token", sam.csrf);
    expect(res.status).toBe(200);
    expect(await quietFor(socket, "disconnect")).toEqual([]);
    // Even the token from before the rotation still identifies the (same, open) session.
    const again = await connect(url, sam.socketHeaders);
    expect((await identities(realtime)).get(again.id)).toEqual({ id: sam.user.id, role: "user" });
  });

  it("mid-rotation (old token claimed, new one not written yet) the session is still open", async () => {
    const { url, realtime } = await startServer();
    const sam = await userWithAuth("user");
    // The instant inside a refresh after its claim and before its insert: the family's only token
    // is revoked by rotation, but the session has not ended.
    await RefreshToken.updateMany({ familyId: sam.sid }, { $set: { revokedAt: new Date() } });
    const socket = await connect(url, {
      Cookie: `access_token=${sam.headers.Authorization.slice(7)}`,
    });
    expect((await identities(realtime)).get(socket.id)).toEqual({
      id: String(sam.user._id),
      role: "user",
    });
    // Ending the session (endedAt) is what makes it anonymous.
    await RefreshToken.updateMany({ familyId: sam.sid }, { $set: { endedAt: new Date() } });
    const after = open(url, { Cookie: `access_token=${sam.headers.Authorization.slice(7)}` });
    await once(after, "auth:expired");
  });

  it("a logout committed while a handshake is being checked does not leave that socket connected", async () => {
    const { app, url, realtime } = await startServer();
    const sam = await signUp(app, "sam@example.com");
    // Hold the handshake's session read: it reads the OPEN session, then waits, as a slow database
    // would, while the logout commits and is announced.
    const original = RefreshToken.exists.bind(RefreshToken);
    let reached;
    const readDone = new Promise((resolve) => (reached = resolve));
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    vi.spyOn(RefreshToken, "exists").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      reached();
      await gate;
      return result;
    });

    const socket = open(url, sam.socketHeaders);
    await readDone;
    expect((await logOut(app, sam)).status).toBe(204);
    release();

    // The stale "logged in" answer must not stick: the server drops the socket at once.
    await once(socket, "disconnect");
    const ids = await identities(realtime);
    expect([...ids.values()].filter((u) => u?.id === sam.user.id)).toEqual([]);
  });

  it("a token from before sessions were named (no sid) connects anonymously and is told to refresh", async () => {
    const { url, realtime } = await startServer();
    const sam = await userWithAuth("user");
    const legacy = jwt.sign({ role: "buyer" }, env.JWT_ACCESS_SECRET, {
      subject: String(sam.user._id),
      expiresIn: "5m",
    });
    const socket = open(url, { Cookie: `access_token=${legacy}` });
    await once(socket, "auth:expired");
    expect((await identities(realtime)).get(socket.id)).toBeNull();
  });
});

describe("per-IP cap on open connections", () => {
  const refused = (url, headers, opts) =>
    connect(url, headers, opts).then(
      () => false,
      () => true,
    );

  it("refuses the connection over the cap; a closed one frees its place; nothing is left behind", async () => {
    const { url, realtime } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "3" });
    const a = await connect(url);
    // Polling first, then the upgrade: still one connection (the upgrade carries its sid).
    const b = await connect(url, {}, { transports: ["polling", "websocket"] });
    const c = await connect(url);
    expect([...realtime.connectionsPerIp().values()]).toEqual([3]);
    expect(await refused(url)).toBe(true);
    expect(await refused(url, {}, { transports: ["polling"] })).toBe(true);

    const gone = once(a, "disconnect");
    a.disconnect();
    await gone;
    await vi.waitFor(() => expect([...realtime.connectionsPerIp().values()]).toEqual([2]));
    const d = await connect(url);
    expect(d.connected).toBe(true);

    for (const s of [b, c, d]) s.disconnect();
    await vi.waitFor(() => expect(realtime.connectionsPerIp().size).toBe(0));
  });

  it("simultaneous handshakes cannot overshoot the cap", async () => {
    const { url, realtime } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "3" });
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => connect(url)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect([...realtime.connectionsPerIp().values()]).toEqual([3]);
  });

  it("X-Forwarded-For is ignored unless a proxy is trusted (it cannot be used to dodge the cap)", async () => {
    const direct = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "2" });
    await connect(direct.url, { "X-Forwarded-For": "198.51.100.1" });
    await connect(direct.url, { "X-Forwarded-For": "198.51.100.2" });
    expect(await refused(direct.url, { "X-Forwarded-For": "198.51.100.3" })).toBe(true);

    const proxied = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "2", TRUST_PROXY: "1" });
    for (const ip of ["198.51.100.1", "198.51.100.1", "198.51.100.2"]) {
      await connect(proxied.url, { "X-Forwarded-For": ip });
    }
    expect(await refused(proxied.url, { "X-Forwarded-For": "198.51.100.1" })).toBe(true);
    expect(Object.fromEntries(proxied.realtime.connectionsPerIp())).toEqual({
      "198.51.100.1": 2,
      "198.51.100.2": 1,
    });
  });

  it("the default cap is 50", () => {
    expect(
      makeEnv({ SOCKET_MAX_CONNECTIONS_PER_IP: undefined }).SOCKET_MAX_CONNECTIONS_PER_IP,
    ).toBe(50);
  });
});

describe("shared IP addresses: signed-in connections count per account", () => {
  const refused = (url, headers) =>
    connect(url, headers).then(
      () => false,
      () => true,
    );
  const cookieOf = (u) => ({ Cookie: `access_token=${u.headers.Authorization.slice(7)}` });

  it("people signed in behind one IP are not limited by the anonymous per-IP cap", async () => {
    const { url, realtime } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "2" });
    await connect(url);
    await connect(url);
    expect(await refused(url)).toBe(true); // anonymous: the IP cap applies
    for (let i = 0; i < 4; i++) await connect(url, cookieOf(await userWithAuth("user")));
    expect([...realtime.connectionsPerIp().values()]).toEqual([2]);
    expect(realtime.connectionsPerAccount().size).toBe(4);
    expect([...realtime.connectionsTotalPerIp().values()]).toEqual([6]);
  });

  it("one account has its own cap, across its sessions", async () => {
    const { url } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_ACCOUNT: "2" });
    const sam = await userWithAuth("user");
    const phone = await openSession(sam.user);
    await connect(url, cookieOf(sam));
    await connect(url, { Cookie: `access_token=${phone.token}` });
    expect(await refused(url, cookieOf(sam))).toBe(true);
    expect(await refused(url, { Cookie: `access_token=${phone.token}` })).toBe(true);
    await connect(url, cookieOf(await userWithAuth("user"))); // another account is fine
  });

  it("everything from one IP has a ceiling, so accounts cannot be used to get around the cap", async () => {
    const { url } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL: "3" });
    for (let i = 0; i < 3; i++) await connect(url, cookieOf(await userWithAuth("user")));
    expect(await refused(url, cookieOf(await userWithAuth("user")))).toBe(true);
    expect(await refused(url)).toBe(true);
  });

  it("an expired token counts as anonymous (the IP cap)", async () => {
    const { url, realtime } = await startServer({ SOCKET_MAX_CONNECTIONS_PER_IP: "1" });
    const sam = await userWithAuth("user");
    const expired = jwt.sign({ role: "buyer", sid: sam.sid }, env.JWT_ACCESS_SECRET, {
      subject: String(sam.user._id),
      expiresIn: -10,
    });
    await connect(url, { Cookie: `access_token=${expired}` });
    expect(await refused(url)).toBe(true);
    expect(realtime.connectionsPerAccount().size).toBe(0);
  });

  it("the defaults: 20 per account, 1,000 per IP in all", () => {
    const e = makeEnv({
      SOCKET_MAX_CONNECTIONS_PER_ACCOUNT: undefined,
      SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL: undefined,
    });
    expect([e.SOCKET_MAX_CONNECTIONS_PER_ACCOUNT, e.SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL]).toEqual([
      20, 1000,
    ]);
  });
});
