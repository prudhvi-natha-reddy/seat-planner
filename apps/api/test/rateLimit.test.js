import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createRateLimiter } from "../src/lib/rateLimiter.js";
import { startDb, stopDb, buildApp, userWithAuth } from "./helpers.js";

/** A limiter driven by a fake clock, so window maths is tested exactly. */
function fakeLimiter(opts) {
  let t = 1_000_000 * 60_000; // aligned to a window boundary
  const limiter = createRateLimiter({ windowMs: 60_000, now: () => t, ...opts });
  return { limiter, advance: (ms) => (t += ms) };
}
const hits = (limiter, key, n) => Array.from({ length: n }, () => limiter.hit(key).allowed);

describe("sliding-window rate limiter (unit)", () => {
  it("allows `max` hits per window, then blocks with a positive Retry-After", () => {
    const { limiter } = fakeLimiter({ max: 3 });
    expect(hits(limiter, "k", 4)).toEqual([true, true, true, false]);
    const blocked = limiter.hit("k");
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.retryAfterMs).toBeLessThanOrEqual(120_000);
  });

  it("keys are independent", () => {
    const { limiter } = fakeLimiter({ max: 1 });
    expect(limiter.hit("a").allowed).toBe(true);
    expect(limiter.hit("b").allowed).toBe(true);
    expect(limiter.hit("a").allowed).toBe(false);
  });

  it("weights the previous window: halfway into the next window, half of it still counts", () => {
    const { limiter, advance } = fakeLimiter({ max: 10 });
    hits(limiter, "k", 10);
    advance(90_000); // 30 s into the next window: previous window weighs 0.5 -> estimate 5
    expect(hits(limiter, "k", 6)).toEqual([true, true, true, true, true, false]);
  });

  it("a request is allowed again exactly when Retry-After says", () => {
    for (const [max, burst, wait] of [
      [5, 5, 0],
      [10, 10, 70_000],
      [3, 3, 45_000],
    ]) {
      const { limiter, advance } = fakeLimiter({ max });
      hits(limiter, "k", burst);
      advance(wait);
      while (limiter.hit("k").allowed); // drain whatever budget is left
      const { retryAfterMs } = limiter.hit("k");
      advance(retryAfterMs);
      expect(limiter.hit("k").allowed).toBe(true);
    }
  });

  it("forgets everything after two idle windows", () => {
    const { limiter, advance } = fakeLimiter({ max: 2 });
    hits(limiter, "k", 2);
    advance(120_000);
    expect(hits(limiter, "k", 2)).toEqual([true, true]);
  });

  it("prunes stale keys on the request path (no timers)", () => {
    const { limiter, advance } = fakeLimiter({ max: 5 });
    for (let i = 0; i < 100; i++) limiter.hit(`ip-${i}`);
    expect(limiter.size()).toBe(100);
    advance(180_000);
    limiter.hit("someone-new");
    expect(limiter.size()).toBe(1);
  });

  it("never tracks more than maxKeys (bounded memory under a key flood)", () => {
    const { limiter } = fakeLimiter({ max: 5, maxKeys: 50 });
    for (let i = 0; i < 1_000; i++) limiter.hit(`spoofed-${i}`);
    expect(limiter.size()).toBe(50);
  });
});

describe("rate limits over HTTP", () => {
  beforeAll(startDb);
  afterAll(stopDb);

  const login = (app, email, ip) => {
    const req = request(app).post("/api/v1/auth/login");
    if (ip) req.set("X-Forwarded-For", ip);
    return req.send({ email, password: "wrong-password" });
  };

  it("login: 429 with Retry-After once the per-IP budget is spent", async () => {
    const app = buildApp({ env: { RATE_LIMIT_AUTH_PER_IP: "3" } });
    for (let i = 0; i < 3; i++) expect((await login(app, `u${i}@x.io`)).status).toBe(401);
    const res = await login(app, "u9@x.io");
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("RATE_LIMITED");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.body.error.retryAfterSeconds).toBe(Number(res.headers["retry-after"]));
  });

  it("without TRUST_PROXY, a spoofed X-Forwarded-For does not buy a fresh budget", async () => {
    const app = buildApp({ env: { RATE_LIMIT_AUTH_PER_IP: "2" } });
    await login(app, "a@x.io", "1.1.1.1");
    await login(app, "a@x.io", "2.2.2.2");
    expect((await login(app, "a@x.io", "3.3.3.3")).status).toBe(429);
  });

  it("behind a trusted proxy, each client IP gets its own budget", async () => {
    const app = buildApp({ env: { RATE_LIMIT_AUTH_PER_IP: "1", TRUST_PROXY: "true" } });
    expect((await login(app, "a@x.io", "1.1.1.1")).status).toBe(401);
    expect((await login(app, "b@x.io", "2.2.2.2")).status).toBe(401);
    expect((await login(app, "c@x.io", "1.1.1.1")).status).toBe(429);
  });

  it("login: per-email budget applies across IPs (and is case-insensitive)", async () => {
    const app = buildApp({ env: { RATE_LIMIT_LOGIN_PER_EMAIL: "2", TRUST_PROXY: "true" } });
    await login(app, "victim@x.io", "1.1.1.1");
    await login(app, "VICTIM@x.io", "2.2.2.2");
    expect((await login(app, "victim@x.io", "3.3.3.3")).status).toBe(429);
    expect((await login(app, "other@x.io", "3.3.3.3")).status).toBe(401);
  });

  it("holds: per-user budget (counted even for invalid requests)", async () => {
    const app = buildApp({ env: { RATE_LIMIT_HOLDS_PER_USER: "2" } });
    const { headers } = await userWithAuth("buyer");
    const post = () =>
      request(app).post("/api/v1/events/000000000000000000000000/holds").set(headers).send({});
    expect((await post()).status).toBe(400);
    expect((await post()).status).toBe(400);
    expect((await post()).status).toBe(429);
  });
});
