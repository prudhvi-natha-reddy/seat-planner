import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import argon2 from "argon2";
import mongoose from "mongoose";
import request from "supertest";
import { startDb, stopDb, clearDb, buildApp } from "./helpers.js";
import { User } from "../src/modules/auth/user.model.js";
import { RefreshToken } from "../src/modules/auth/refreshToken.model.js";
import { seedDemoEvent, DEMO_ADMIN } from "../src/scripts/seed.js";
import {
  isDemoEmail,
  demoSeedProblem,
  assertDemoSeedAllowed,
  DemoSeedRefused,
  productionStartupChecks,
  DemoAccountsInProduction,
  markProductionDatabase,
  isProductionDatabase,
  newAccountProblem,
  PUBLIC_DEMO_PASSWORD,
} from "../src/lib/demoGuard.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

/** Runs `fn` with process.env.NODE_ENV temporarily set, and always restores it. */
async function withNodeEnv(value, fn) {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = value;
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = before;
  }
}
const account = async (email, role = "buyer", password = "correct-horse-battery") =>
  User.create({ email, name: "Someone", role, passwordHash: await argon2.hash(password) });

describe("demo emails are matched normalized and case-insensitively", () => {
  it("catches every spelling of a demo address", () => {
    for (const email of [
      "admin@demo.test",
      "Admin@DEMO.Test",
      "  staff@demo.test  ",
      "x@gate.demo.test",
      "x@demo.test.",
      "ｘ@ｄｅｍｏ.ｔｅｓｔ", // full-width letters (NFKC)
    ]) {
      expect(isDemoEmail(email), email).toBe(true);
    }
  });
  it("does not catch look-alikes", () => {
    for (const email of ["demo.test@gmail.com", "x@demo.testing.com", "x@notdemo.test", "", null]) {
      expect(isDemoEmail(email), String(email)).toBe(false);
    }
  });
});

describe("safeguard 1: the demo seed refuses production, not only by NODE_ENV", () => {
  const ok = {
    nodeEnv: "development",
    productionMarker: false,
    hosts: ["127.0.0.1"],
    allowRemote: false,
  };
  it("the rules", () => {
    expect(demoSeedProblem(ok)).toBeNull();
    expect(demoSeedProblem({ ...ok, hosts: ["mongo"] })).toBeNull(); // Docker Compose
    expect(demoSeedProblem({ ...ok, nodeEnv: undefined })).toBeNull(); // missing env, local db: fine
    expect(demoSeedProblem({ ...ok, nodeEnv: "production" })).toMatch(/NODE_ENV/);
    // NODE_ENV missing or wrong, but the database has run in production: still refused.
    expect(demoSeedProblem({ ...ok, nodeEnv: undefined, productionMarker: true })).toMatch(
      /marker/,
    );
    expect(demoSeedProblem({ ...ok, nodeEnv: "development", productionMarker: true })).toMatch(
      /marker/,
    );
    // A remote database (Atlas) needs an explicit opt-in, and the opt-in never beats the marker.
    const atlas = { ...ok, hosts: ["cluster0-shard-00-00.abcde.mongodb.net"] };
    expect(demoSeedProblem(atlas)).toMatch(/not on this machine/);
    expect(demoSeedProblem({ ...atlas, allowRemote: true })).toBeNull();
    expect(demoSeedProblem({ ...atlas, allowRemote: true, productionMarker: true })).toMatch(
      /marker/,
    );
    expect(demoSeedProblem({ ...ok, hosts: [] })).toMatch(/could not be determined/);
  });

  it("refuses with NODE_ENV=production and writes nothing", async () => {
    await withNodeEnv("production", () =>
      expect(seedDemoEvent()).rejects.toBeInstanceOf(DemoSeedRefused),
    );
    expect(await User.countDocuments()).toBe(0);
  });

  it("refuses a database that has run in production, even with NODE_ENV unset", async () => {
    await markProductionDatabase();
    await withNodeEnv(undefined, () =>
      expect(seedDemoEvent()).rejects.toThrow(/production marker/),
    );
    await withNodeEnv("development", () =>
      expect(seedDemoEvent()).rejects.toThrow(/production marker/),
    );
    expect(await User.countDocuments()).toBe(0);
  });

  it("runs normally on a local development database", async () => {
    await expect(assertDemoSeedAllowed({ NODE_ENV: "development" })).resolves.toBeUndefined();
    await seedDemoEvent();
    expect(await User.countDocuments({ email: DEMO_ADMIN.email })).toBe(1);
  });
});

describe("safeguard 2: the API will not start in production with demo accounts", () => {
  it("marks the database as production, and refuses while any demo account exists", async () => {
    await account("real.person@example.com", "admin");
    await expect(productionStartupChecks()).resolves.toBeUndefined();
    expect(await isProductionDatabase()).toBe(true);

    // Inserted around the model (as a hand-made database edit would be), in an odd letter case.
    await mongoose.connection.collection("users").insertOne({
      email: "Admin@Demo.TEST",
      name: "x",
      role: "admin",
      passwordHash: "x",
    });
    await expect(productionStartupChecks()).rejects.toBeInstanceOf(DemoAccountsInProduction);
    await expect(productionStartupChecks()).rejects.toThrow(/Admin@Demo\.TEST.*deleteMany/);
  });
});

describe("safeguard 3: in production, demo emails cannot sign up, log in or refresh", () => {
  const prod = () => buildApp({ env: { NODE_ENV: "production" } });
  const login = (app, email, password) =>
    request(app).post("/api/v1/auth/login").send({ email, password });

  it("a demo account with the published password gets the same answer as a wrong password", async () => {
    await account(DEMO_ADMIN.email, "admin", PUBLIC_DEMO_PASSWORD);
    await account("real.admin@example.com", "admin");
    const app = prod();
    for (const email of [DEMO_ADMIN.email, "ADMIN@DEMO.TEST", " admin@demo.test "]) {
      const res = await login(app, email, PUBLIC_DEMO_PASSWORD);
      expect(res.status, email).toBe(401);
      expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
    }
    expect((await login(app, "nobody@example.com", "wrong-password-1")).body.error.code).toBe(
      "INVALID_CREDENTIALS",
    );
    // Real accounts are unaffected.
    expect((await login(app, "real.admin@example.com", "correct-horse-battery")).status).toBe(200);
    // And outside production the demo login still works (development is unchanged).
    expect((await login(buildApp(), DEMO_ADMIN.email, PUBLIC_DEMO_PASSWORD)).status).toBe(200);
  });

  it("cannot sign up with a demo address", async () => {
    const res = await request(prod())
      .post("/api/v1/auth/register")
      .send({ email: "New@Demo.Test", password: "password12345", name: "Sneaky" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("EMAIL_NOT_ALLOWED");
    expect(await User.countDocuments()).toBe(0);
    const real = await request(prod())
      .post("/api/v1/auth/register")
      .send({ email: "new@example.com", password: "password12345", name: "Real" });
    expect(real.status).toBe(201);
  });

  it("a session started elsewhere cannot be refreshed in production, and its family is revoked", async () => {
    await account(DEMO_ADMIN.email, "admin", PUBLIC_DEMO_PASSWORD);
    const devLogin = await login(buildApp(), DEMO_ADMIN.email, PUBLIC_DEMO_PASSWORD);
    // The session's cookies plus the double-submit CSRF header, exactly as the browser sends them.
    const pick = (name) =>
      devLogin.headers["set-cookie"].find((c) => c.startsWith(`${name}=`)).split(";")[0];
    const res = await request(prod())
      .post("/api/v1/auth/refresh")
      .set("Cookie", [pick("refresh_token"), pick("csrf_token")].join("; "))
      .set("X-CSRF-Token", pick("csrf_token").split("=")[1]);
    expect(res.status).toBe(401);
    expect(await RefreshToken.countDocuments({ revokedAt: null })).toBe(0);
  });
});

describe("create-user never makes an elevated account with a public or weak password", () => {
  it("the rules", () => {
    const base = {
      email: "ops@example.com",
      password: "a-long-private-passphrase",
      production: true,
    };
    expect(newAccountProblem({ ...base, role: "organizer" })).toBeNull();
    for (const role of ["organizer", "staff", "admin"]) {
      expect(newAccountProblem({ ...base, role, password: PUBLIC_DEMO_PASSWORD })).toMatch(
        /public demo/,
      );
      expect(newAccountProblem({ ...base, role, password: "short-pass" })).toMatch(/12 characters/);
    }
    expect(newAccountProblem({ ...base, role: "organizer", email: "Org@Demo.Test" })).toMatch(
      /demo/,
    );
    // Outside production a demo address is fine (that is how the local demo works).
    expect(
      newAccountProblem({ ...base, production: false, role: "buyer", email: "x@demo.test" }),
    ).toBeNull();
  });
});
