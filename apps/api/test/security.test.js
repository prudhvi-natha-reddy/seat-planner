// Phase 9 security review, HTTP side: webhook rate limit, request bodies, headers, cookies, tokens.
// Each test fails if the safeguard it names is removed (see docs/security-review.md).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  makeEnv,
  env,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { createRazorpayMock } from "./razorpayMock.js";
import { Order } from "../src/modules/orders/order.model.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { WebhookEvent } from "../src/modules/payments/webhookEvent.model.js";
import { OutboxJob } from "../src/modules/outbox/outboxJob.model.js";
import { RefreshToken } from "../src/modules/auth/refreshToken.model.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);
afterEach(() => vi.useRealTimers());

const P = "/api/v1";
/** Every security header the API sends, exactly. HSTS is added on HTTPS in production only. */
const API_SECURITY_HEADERS = {
  "content-security-policy": "default-src 'none';frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "origin-agent-cluster": "?1",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-dns-prefetch-control": "off",
  "x-download-options": "noopen",
  "x-frame-options": "DENY",
  "x-permitted-cross-domain-policies": "none",
  "x-xss-protection": "0",
  "cache-control": "no-store",
};
const WEBHOOK = `${P}/webhooks/razorpay`;
const deliver = (app, { body, headers }, ip) => {
  const r = request(app).post(WEBHOOK).set(headers);
  if (ip) r.set("X-Forwarded-For", ip);
  return r.send(body);
};

/** `n` buyers, each holding 2 seats of one event and through Razorpay checkout. */
async function checkedOutOrders(app, n) {
  const ev = await createPublishedEvent(app, { rows: Math.ceil((n * 2) / 10), seatsPerRow: 10 });
  const orders = [];
  for (let i = 0; i < n; i++) {
    const buyer = await userWithAuth("buyer");
    const held = await request(app)
      .post(`${P}/events/${ev.eventId}/holds`)
      .set(buyer.headers)
      .send({ seatIds: ev.seatIds.slice(i * 2, i * 2 + 2) });
    expect(held.status).toBe(201);
    const co = await request(app)
      .post(`${P}/orders/${held.body.order._id}/checkout`)
      .set(buyer.headers);
    expect(co.status).toBe(200);
    orders.push({
      orderId: held.body.order._id,
      providerOrderId: co.body.checkout.providerOrderId,
    });
  }
  return orders;
}

describe("Razorpay webhook rate limit (per IP, before the signature check)", () => {
  it("the default limit absorbs a realistic flash-sale burst with retries; each order settles once", async () => {
    const rzp = createRazorpayMock();
    // RATE_LIMIT_WEBHOOK_PER_IP unset: the production default.
    const app = buildApp({ env: { RATE_LIMIT_WEBHOOK_PER_IP: undefined }, razorpay: rzp.client });
    expect(makeEnv({ RATE_LIMIT_WEBHOOK_PER_IP: undefined }).RATE_LIMIT_WEBHOOK_PER_IP).toBe(600);

    // 30 payments captured within the same minute. For each, Razorpay sends payment.authorized,
    // payment.captured and order.paid, and every one of them is delivered twice (a retry after a
    // slow answer): 180 deliveries from one IP, all at once.
    const orders = await checkedOutOrders(app, 30);
    const deliveries = orders.flatMap(({ providerOrderId }) => {
      const payment = rzp.pay(providerOrderId);
      const events = [
        rzp.webhook("payment.authorized", {
          payment: { ...payment, status: "authorized", captured: false },
        }),
        rzp.webhook("payment.captured", { payment }),
        rzp.webhook("order.paid", { payment }),
      ];
      return [...events, ...events]; // each delivered twice, same event id
    });
    const results = await Promise.all(deliveries.map((d) => deliver(app, d)));

    expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
    for (const { orderId } of orders) {
      expect((await Order.findById(orderId).lean()).status).toBe("PAID");
      expect(await Ticket.countDocuments({ orderId, isLive: true })).toBe(2);
    }
    // Idempotency unchanged: one record per distinct event, one tickets email per order, no refund.
    expect(await WebhookEvent.countDocuments()).toBe(90);
    expect(results.filter((r) => r.body.outcome === "PAID")).toHaveLength(30);
    expect(await OutboxJob.countDocuments({ type: "email" })).toBe(30);
    expect(await OutboxJob.countDocuments({ type: "refund" })).toBe(0);
  });

  it("over the limit: 429 with Retry-After, nothing recorded; Razorpay's later retry is applied", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const rzp = createRazorpayMock();
    const app = buildApp({
      env: { RATE_LIMIT_WEBHOOK_PER_IP: "3", TRUST_PROXY: "true" },
      razorpay: rzp.client,
    });
    const [order] = await checkedOutOrders(app, 1);
    const genuine = rzp.webhook("payment.captured", { payment: rzp.pay(order.providerOrderId) });
    const forged = rzp.webhook("payment.captured", {
      payment: rzp.pay(order.providerOrderId),
      secret: "not-the-webhook-secret",
    });

    // Junk counts too: three forged deliveries are still refused by the signature check...
    for (let i = 0; i < 3; i++) {
      const r = await deliver(app, forged, "203.0.113.7");
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("INVALID_SIGNATURE");
    }
    // ...and the fourth delivery from that IP, even a genuine one, is limited before anything runs.
    const limited = await deliver(app, genuine, "203.0.113.7");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(await WebhookEvent.countDocuments()).toBe(0);
    expect((await Order.findById(order.orderId).lean()).status).toBe("PAYMENT_IN_PROGRESS");

    // Another IP is not affected by this one's budget.
    const elsewhere = rzp.webhook("payment.failed", {
      payment: rzp.pay(order.providerOrderId, { status: "failed" }),
    });
    expect((await deliver(app, elsewhere, "198.51.100.2")).status).toBe(200);

    // Razorpay retries the limited delivery later (same event id): it is applied, exactly once.
    vi.setSystemTime(Date.now() + 2 * 60_000);
    const retried = await deliver(app, genuine, "203.0.113.7");
    expect(retried.status).toBe(200);
    expect(retried.body.outcome).toBe("PAID");
    expect(await Ticket.countDocuments({ orderId: order.orderId, isLive: true })).toBe(2);
    expect((await deliver(app, genuine, "203.0.113.7")).body.outcome).toBe("DUPLICATE");
  });
});

describe("request bodies: client mistakes are 4xx with a fixed message, never a 500", () => {
  let app;
  beforeAll(() => {
    app = buildApp();
  });

  it("malformed JSON is 400 INVALID_JSON, without the parser's message", async () => {
    const res = await request(app)
      .post(`${P}/auth/login`)
      .set("Content-Type", "application/json")
      .send('{"email": "a@b.c", ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_JSON", message: "The request body is not valid JSON" },
    });
  });

  it("a JSON body over 100 KB is 413", async () => {
    const res = await request(app)
      .post(`${P}/auth/login`)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@b.c", password: "x".repeat(120_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("a webhook body over 256 KB is 413 (so Razorpay does not retry it as a server error)", async () => {
    const res = await request(app)
      .post(WEBHOOK)
      .set("Content-Type", "application/json")
      .send("x".repeat(300_000));
    expect(res.status).toBe(413);
  });

  it("an unexpected error is a bare 500: no message, stack or details", async () => {
    // The buyer's token names a user id the database read fails on.
    const { default: mongoose } = await import("mongoose");
    const spy = vi.spyOn(mongoose.Model, "findById").mockImplementationOnce(() => {
      throw new Error("connection to 10.0.0.5:27017 lost; secret=hunter2");
    });
    const buyer = await userWithAuth("buyer");
    const res = await request(app).get(`${P}/me`).set(buyer.headers);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "INTERNAL", message: "Something went wrong" } });
    expect(res.text).not.toMatch(/10\.0\.0\.5|hunter2|at /);
  });
});

describe("security headers", () => {
  it("API responses: nothing may load, run or frame; never stored; no framework banner", async () => {
    const app = buildApp();
    const buyer = await userWithAuth("buyer");
    for (const res of [
      await request(app).get(`${P}/events`),
      await request(app).get(`${P}/me`).set(buyer.headers),
      await request(app).get(`${P}/nope`),
    ]) {
      // Exactly these security headers, with these values (docs/security-review.md, "Security
      // headers"); a header added, removed or changed fails here until the table is updated.
      const security = Object.fromEntries(
        Object.entries(res.headers).filter(([name]) => API_SECURITY_HEADERS[name] !== undefined),
      );
      expect(security).toEqual(API_SECURITY_HEADERS);
      expect(res.headers["x-powered-by"]).toBeUndefined();
      // Not production over HTTPS: no HSTS (development and tests run over plain HTTP).
      expect(res.headers["strict-transport-security"]).toBeUndefined();
    }
  });

  it("HSTS only on HTTPS answers in production (directly or via a trusted proxy)", async () => {
    const prod = buildApp({ env: { NODE_ENV: "production", TRUST_PROXY: "1" } });
    const overHttp = await request(prod).get(`${P}/events`);
    expect(overHttp.headers["strict-transport-security"]).toBeUndefined();
    const overHttps = await request(prod).get(`${P}/events`).set("X-Forwarded-Proto", "https");
    expect(overHttps.headers["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    // Without a trusted proxy the header is not believed (a client could send it).
    const untrusted = buildApp({ env: { NODE_ENV: "production" } });
    const spoofed = await request(untrusted).get(`${P}/events`).set("X-Forwarded-Proto", "https");
    expect(spoofed.headers["strict-transport-security"]).toBeUndefined();
    // Never outside production, even over HTTPS.
    const dev = buildApp({ env: { TRUST_PROXY: "1" } });
    const devHttps = await request(dev).get(`${P}/events`).set("X-Forwarded-Proto", "https");
    expect(devHttps.headers["strict-transport-security"]).toBeUndefined();
  });

  it("CORS allows exactly the configured origins, with spaces after commas tolerated", async () => {
    const app = buildApp({ env: { CORS_ORIGIN: "http://a.test, http://b.test" } });
    const preflight = (origin) =>
      request(app)
        .options(`${P}/auth/login`)
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST");
    expect((await preflight("http://b.test")).headers["access-control-allow-origin"]).toBe(
      "http://b.test",
    );
    expect((await preflight("http://evil.test")).headers["access-control-allow-origin"]).toBe(
      undefined,
    );
  });
});

describe("session cookies in production", () => {
  const cookie = (res, name) => res.headers["set-cookie"].find((c) => c.startsWith(`${name}=`));

  it("httpOnly + Secure + SameSite=Lax, refresh token scoped to /api/v1/auth; logout clears all three", async () => {
    const app = buildApp({ env: { NODE_ENV: "production" } });
    const res = await request(app)
      .post(`${P}/auth/register`)
      .send({ email: "cookies@example.com", password: "a-long-password", name: "C" });
    expect(res.status).toBe(201);

    const access = cookie(res, "access_token");
    const refresh = cookie(res, "refresh_token");
    const csrf = cookie(res, "csrf_token");
    for (const c of [access, refresh, csrf]) {
      expect(c).toMatch(/; Secure/);
      expect(c).toMatch(/; SameSite=Lax/);
    }
    expect(access).toMatch(/; HttpOnly/);
    expect(access).toMatch(/; Path=\/;/);
    expect(refresh).toMatch(/; HttpOnly/);
    expect(refresh).toMatch(/; Path=\/api\/v1\/auth/);
    expect(csrf).not.toMatch(/HttpOnly/); // read by our JS for the double-submit header

    const jar = res.headers["set-cookie"].map((c) => c.split(";")[0]).join("; ");
    const csrfValue = csrf.split(";")[0].split("=")[1];
    const out = await request(app)
      .post(`${P}/auth/logout`)
      .set("Cookie", jar)
      .set("X-CSRF-Token", csrfValue);
    expect(out.status).toBe(204);
    for (const name of ["access_token", "refresh_token", "csrf_token"]) {
      expect(cookie(out, name)).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(cookie(out, name)).toMatch(/; Secure/);
    }
  });
});

describe("access tokens", () => {
  it("only HS256 is accepted: a token signed with the right secret but another algorithm is refused", async () => {
    const app = buildApp();
    const buyer = await userWithAuth("buyer");
    const sign = (algorithm) =>
      jwt.sign({ role: "buyer", sid: buyer.sid }, env.JWT_ACCESS_SECRET, {
        subject: String(buyer.user._id),
        expiresIn: "5m",
        algorithm,
      });
    const me = (token) => request(app).get(`${P}/me`).set("Authorization", `Bearer ${token}`);
    expect((await me(sign("HS256"))).status).toBe(200);
    for (const algorithm of ["HS384", "HS512"]) {
      expect((await me(sign(algorithm))).status, algorithm).toBe(401);
    }
    const unsigned = jwt.sign({ role: "admin", sub: String(buyer.user._id) }, null, {
      algorithm: "none",
    });
    expect((await me(unsigned)).status).toBe(401);
  });

  it("name their session: logout with only the access token ends that session", async () => {
    const app = buildApp();
    const reg = await request(app)
      .post(`${P}/auth/register`)
      .send({ email: "sid@example.com", password: "a-long-password", name: "S" });
    const access = reg.headers["set-cookie"].find((c) => c.startsWith("access_token="));
    const refresh = reg.headers["set-cookie"].find((c) => c.startsWith("refresh_token="));
    const { sid } = jwt.decode(access.split(";")[0].split("=")[1]);
    const family = await RefreshToken.findOne({ familyId: sid }).lean();
    expect(String(family.userId)).toBe(reg.body.user.id);

    // A client without the refresh cookie (e.g. its path did not match) still logs out properly.
    const token = access.split(";")[0].split("=")[1];
    expect(
      (await request(app).post(`${P}/auth/logout`).set("Authorization", `Bearer ${token}`)).status,
    ).toBe(204);
    expect(await RefreshToken.countDocuments({ familyId: sid, endedAt: null })).toBe(0);
    const csrf = reg.headers["set-cookie"].find((c) => c.startsWith("csrf_token=")).split(";")[0];
    const again = await request(app)
      .post(`${P}/auth/refresh`)
      .set("Cookie", `${refresh.split(";")[0]}; ${csrf}`)
      .set("X-CSRF-Token", csrf.split("=")[1]);
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("logout cannot end someone else's session by naming its id", async () => {
    const app = buildApp();
    const victim = await userWithAuth("buyer");
    const attacker = await userWithAuth("buyer");
    const forged = jwt.sign({ role: "buyer", sid: victim.sid }, env.JWT_ACCESS_SECRET, {
      subject: String(attacker.user._id),
      expiresIn: "5m",
    });
    await request(app).post(`${P}/auth/logout`).set("Authorization", `Bearer ${forged}`);
    expect(await RefreshToken.countDocuments({ familyId: victim.sid, endedAt: null })).toBe(1);
  });
});

describe("session refresh has its own per-IP budget", () => {
  it("over RATE_LIMIT_REFRESH_PER_IP: 429; logging in still works", async () => {
    const app = buildApp({ env: { RATE_LIMIT_REFRESH_PER_IP: "2" } });
    for (let i = 0; i < 2; i++) {
      expect((await request(app).post(`${P}/auth/refresh`)).status).toBe(401); // no cookie
    }
    const limited = await request(app).post(`${P}/auth/refresh`);
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    const reg = await request(app)
      .post(`${P}/auth/register`)
      .send({ email: "budget@example.com", password: "a-long-password", name: "B" });
    expect(reg.status).toBe(201);
  });
});

/** Cookies from a real sign-up or login, as the browser sends them back. */
function browser(res) {
  const cookies = res.headers["set-cookie"].map((c) => c.split(";")[0]);
  const csrf = cookies.find((c) => c.startsWith("csrf_token=")).split("=")[1];
  return {
    cookie: cookies.join("; "),
    csrf,
    access: cookies.find((c) => c.startsWith("access_token=")),
  };
}
const signUp = (app, email) =>
  request(app).post(`${P}/auth/register`).send({ email, password: "a-long-password", name: "S" });
const logIn = (app, email) =>
  request(app).post(`${P}/auth/login`).send({ email, password: "a-long-password" });
const refreshWith = (app, b) =>
  request(app).post(`${P}/auth/refresh`).set("Cookie", b.cookie).set("X-CSRF-Token", b.csrf);

describe("every authenticated request checks that its session is still open", () => {
  it("after logout the old access token is refused at once; the other device carries on", async () => {
    const app = buildApp();
    const laptop = browser(await signUp(app, "open@example.com"));
    const phone = browser(await logIn(app, "open@example.com"));
    const asLaptop = (path) => request(app).get(`${P}${path}`).set("Cookie", laptop.access);
    expect((await asLaptop("/me")).status).toBe(200);

    await request(app)
      .post(`${P}/auth/logout`)
      .set("Cookie", laptop.cookie)
      .set("X-CSRF-Token", laptop.csrf);
    // The token itself has 15 minutes left; the session behind it has ended.
    for (const path of ["/me", "/me/tickets", "/me/organizer-application"]) {
      const res = await asLaptop(path);
      expect(res.status, path).toBe(401);
      expect(res.body.error.message, path).toBe("This session has ended");
    }
    expect((await request(app).get(`${P}/me`).set("Cookie", phone.access)).status).toBe(200);
  });

  it("a replayed refresh token ends the session: its access token stops working too", async () => {
    const app = buildApp();
    const b = browser(await signUp(app, "replay@example.com"));
    expect((await refreshWith(app, b)).status).toBe(200); // rotates; b.cookie's token is now spent
    expect((await refreshWith(app, b)).status).toBe(401); // replayed: the whole session ends
    expect((await request(app).get(`${P}/me`).set("Cookie", b.access)).status).toBe(401);
  });

  it("a rotation is not an ending: the access token from before it still works", async () => {
    const app = buildApp();
    const b = browser(await signUp(app, "rotate@example.com"));
    expect((await refreshWith(app, b)).status).toBe(200);
    expect((await request(app).get(`${P}/me`).set("Cookie", b.access)).status).toBe(200);
  });

  it("a token without a session id is refused", async () => {
    const app = buildApp();
    const buyer = await userWithAuth("buyer");
    const legacy = jwt.sign({ role: "buyer" }, env.JWT_ACCESS_SECRET, {
      subject: String(buyer.user._id),
      expiresIn: "5m",
    });
    expect(
      (await request(app).get(`${P}/me`).set("Authorization", `Bearer ${legacy}`)).status,
    ).toBe(401);
  });

  it("on public routes an ended session is anonymous (an owner's draft disappears)", async () => {
    const app = buildApp();
    const org = await userWithAuth("organizer");
    const draft = await request(app)
      .post(`${P}/events`)
      .set(org.headers)
      .send({
        title: "Draft",
        venue: "Hall",
        startsAt: new Date(Date.now() + 30 * 86_400_000),
        salesOpenAt: new Date(Date.now() - 86_400_000),
        salesCloseAt: new Date(Date.now() + 29 * 86_400_000),
      });
    const view = () => request(app).get(`${P}/events/${draft.body.event._id}`).set(org.headers);
    expect((await view()).status).toBe(200);
    await RefreshToken.updateMany({ familyId: org.sid }, { $set: { endedAt: new Date() } });
    expect((await view()).status).toBe(404);
  });
});

describe("refresh budgets: failures per IP, refreshes per session and per account", () => {
  it("successful refreshes do not use the IP budget (people behind one shared IP)", async () => {
    const app = buildApp({ env: { RATE_LIMIT_REFRESH_PER_IP: "2" } });
    // Five people behind one office NAT refresh their sessions: none of them is limited.
    for (let i = 0; i < 5; i++) {
      const b = browser(await signUp(app, `nat${i}@example.com`));
      expect((await refreshWith(app, b)).status).toBe(200);
    }
    // Failed attempts from that IP are what is counted.
    for (let i = 0; i < 2; i++)
      expect((await request(app).post(`${P}/auth/refresh`)).status).toBe(401);
    expect((await request(app).post(`${P}/auth/refresh`)).status).toBe(429);
  });

  it("per session: over the limit is 429 and the session is left exactly as it was", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); // before the app: its limiters read this clock
    const app = buildApp({ env: { RATE_LIMIT_REFRESH_PER_SESSION: "2" } });
    let b = browser(await signUp(app, "tab@example.com"));
    for (let i = 0; i < 2; i++) {
      const res = await refreshWith(app, b);
      expect(res.status).toBe(200);
      b = { ...browser(res), cookie: browser(res).cookie };
    }
    const limited = await refreshWith(app, b);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // Not rotated, not ended: the same token and session work once the minute is over.
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await refreshWith(app, b)).status).toBe(200);
  });

  it("per account: all of one person's sessions together", async () => {
    const app = buildApp({ env: { RATE_LIMIT_REFRESH_PER_ACCOUNT: "2" } });
    const first = browser(await signUp(app, "devices@example.com"));
    const second = browser(await logIn(app, "devices@example.com"));
    const third = browser(await logIn(app, "devices@example.com"));
    expect((await refreshWith(app, first)).status).toBe(200);
    expect((await refreshWith(app, second)).status).toBe(200);
    expect((await refreshWith(app, third)).status).toBe(429);
    // Someone else on the same IP is unaffected.
    const other = browser(await signUp(app, "neighbour@example.com"));
    expect((await refreshWith(app, other)).status).toBe(200);
  });

  it("the defaults", () => {
    const e = makeEnv({
      RATE_LIMIT_REFRESH_PER_IP: undefined,
      RATE_LIMIT_REFRESH_PER_SESSION: undefined,
      RATE_LIMIT_REFRESH_PER_ACCOUNT: undefined,
    });
    expect([
      e.RATE_LIMIT_REFRESH_PER_IP,
      e.RATE_LIMIT_REFRESH_PER_SESSION,
      e.RATE_LIMIT_REFRESH_PER_ACCOUNT,
    ]).toEqual([60, 10, 30]);
  });
});
