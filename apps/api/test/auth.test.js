import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import argon2 from "argon2";
import { startDb, stopDb, clearDb, buildApp } from "./helpers.js";
import { User } from "../src/modules/auth/user.model.js";
import { RefreshToken } from "../src/modules/auth/refreshToken.model.js";

const creds = { email: "a@example.com", password: "password123", name: "Asha" };
let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

/** Pull a cookie value out of a Set-Cookie header list. */
const cookie = (res, name) =>
  res.headers["set-cookie"]
    ?.find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
    .split("=")[1];

/** Build the Cookie + CSRF headers a browser would send. */
const asBrowser = (res) => {
  const jar = ["access_token", "refresh_token", "csrf_token"]
    .map((n) => `${n}=${cookie(res, n)}`)
    .join("; ");
  return { Cookie: jar, "X-CSRF-Token": cookie(res, "csrf_token") };
};

describe("register / login", () => {
  it("registers a buyer, ignoring any role in the body", async () => {
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({ ...creds, role: "admin" });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("buyer");
    expect(res.body.user).not.toHaveProperty("passwordHash");
    const stored = await User.findOne({ email: creds.email });
    expect(stored.passwordHash).toMatch(/^\$argon2/);
  });

  it("rejects a duplicate email with 409", async () => {
    await request(app).post("/api/v1/auth/register").send(creds);
    const res = await request(app).post("/api/v1/auth/register").send(creds);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("rejects invalid input and NoSQL operator injection", async () => {
    const bad = await request(app)
      .post("/api/v1/auth/register")
      .send({ ...creds, password: "x" });
    expect(bad.status).toBe(400);
    await request(app).post("/api/v1/auth/register").send(creds);
    const inj = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: { $ne: null }, password: { $ne: null } });
    expect(inj.status).toBe(400);
  });

  it("logs in with the right password and sets httpOnly cookies", async () => {
    await request(app).post("/api/v1/auth/register").send(creds);
    const res = await request(app).post("/api/v1/auth/login").send(creds);
    expect(res.status).toBe(200);
    const access = res.headers["set-cookie"].find((c) => c.startsWith("access_token="));
    expect(access).toMatch(/HttpOnly/i);
    expect(cookie(res, "csrf_token")).toBeTruthy();
  });

  it("returns the same error for a wrong password and an unknown email", async () => {
    await request(app).post("/api/v1/auth/register").send(creds);
    const wrong = await request(app)
      .post("/api/v1/auth/login")
      .send({ ...creds, password: "nope-nope" });
    const unknown = await request(app)
      .post("/api/v1/auth/login")
      .send({ ...creds, email: "x@example.com" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it.each(["buyer", "organizer", "staff", "admin"])("login works for role %s", async (role) => {
    await User.create({
      email: `${role}@example.com`,
      name: role,
      role,
      passwordHash: await argon2.hash("password123"),
    });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: `${role}@example.com`, password: "password123" });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe(role);
    const me = await request(app).get("/api/v1/me").set(asBrowser(res));
    expect(me.body.user.role).toBe(role);
  });
});

describe("/me", () => {
  it("requires authentication", async () => {
    const res = await request(app).get("/api/v1/me");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });
});

describe("refresh token rotation", () => {
  it("rotates: new token works, old token is rejected", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const first = asBrowser(login);
    const rotated = await request(app).post("/api/v1/auth/refresh").set(first);
    expect(rotated.status).toBe(200);
    expect(cookie(rotated, "refresh_token")).not.toBe(cookie(login, "refresh_token"));
    const replay = await request(app).post("/api/v1/auth/refresh").set(first);
    expect(replay.status).toBe(401);
  });

  it("replaying an old token revokes the whole family", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const first = asBrowser(login);
    const rotated = await request(app).post("/api/v1/auth/refresh").set(first);
    await request(app).post("/api/v1/auth/refresh").set(first); // attacker replays old token
    const legit = await request(app).post("/api/v1/auth/refresh").set(asBrowser(rotated));
    expect(legit.status).toBe(401); // the newest token was revoked too
    expect(await RefreshToken.countDocuments({ revokedAt: null })).toBe(0);
  });

  it("two concurrent refreshes with one token: exactly one succeeds", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const h = asBrowser(login);
    const results = await Promise.all([
      request(app).post("/api/v1/auth/refresh").set(h),
      request(app).post("/api/v1/auth/refresh").set(h),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it("stores only a hash of the refresh token", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const raw = cookie(login, "refresh_token");
    expect(await RefreshToken.countDocuments({ tokenHash: raw })).toBe(0);
  });

  it("logout revokes the session", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const h = asBrowser(login);
    expect((await request(app).post("/api/v1/auth/logout").set(h)).status).toBe(204);
    expect((await request(app).post("/api/v1/auth/refresh").set(h)).status).toBe(401);
  });
});

describe("CSRF", () => {
  it("rejects a state-changing request without the CSRF header", async () => {
    const login = await request(app).post("/api/v1/auth/register").send(creds);
    const { Cookie } = asBrowser(login);
    const res = await request(app).post("/api/v1/auth/refresh").set({ Cookie });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF");
  });
});
