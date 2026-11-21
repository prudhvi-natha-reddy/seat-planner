import mongoose from "mongoose";
import request from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadEnv } from "../src/lib/env.js";
import { ensureIndexes } from "../src/lib/db.js";
import { createApp } from "../src/app.js";
import { RZP, createRazorpayMock } from "./razorpayMock.js";

const TEST_ENV = {
  NODE_ENV: "test",
  MONGO_URI: "unused",
  JWT_ACCESS_SECRET: "test-secret-test-secret-test-secret-123",
  // Most tests fire many requests from one IP; rate-limit tests opt back in with low limits.
  RATE_LIMIT_AUTH_PER_IP: "100000",
  RATE_LIMIT_LOGIN_PER_EMAIL: "100000",
  RATE_LIMIT_HOLDS_PER_USER: "100000",
  RATE_LIMIT_HOLDS_PER_IP: "100000",
  RATE_LIMIT_CHECKOUT_PER_USER: "100000",
  RATE_LIMIT_SCANS_PER_STAFF: "100000",
  RATE_LIMIT_REFRESH_PER_IP: "100000",
  RATE_LIMIT_REFRESH_PER_SESSION: "100000",
  RATE_LIMIT_REFRESH_PER_ACCOUNT: "100000",
  RATE_LIMIT_WEBHOOK_PER_IP: "100000",
  // Test-only values; every Razorpay call in tests goes to the in-memory mock (razorpayMock.js).
  RAZORPAY_KEY_ID: RZP.keyId,
  RAZORPAY_KEY_SECRET: RZP.keySecret,
  RAZORPAY_WEBHOOK_SECRET: RZP.webhookSecret,
  TICKET_QR_SECRET: "test-qr-secret-test-qr-secret-test-qr-secret",
};

export const env = loadEnv(TEST_ENV);
/** Test env with overrides, e.g. low rate limits. */
export const makeEnv = (overrides = {}) => loadEnv({ ...TEST_ENV, ...overrides });

let replSet;

/** Replica set (not standalone) so transactions behave like production. */
export async function startDb() {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
  // The unique indexes ARE the concurrency guarantee: they must exist before the first request.
  await ensureIndexes();
}

export async function stopDb() {
  await mongoose.disconnect();
  await replSet.stop();
}

/** Empties collections but keeps their indexes. */
export async function clearDb() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

/**
 * @param {{ redis?: object | null, env?: Record<string, string>, razorpay?: object }} [opts]
 *   redis: stub for /readyz (null = Redis not configured); env: overrides, e.g. low rate limits;
 *   razorpay: client from createRazorpayMock() (default: a fresh mock, so no test reaches the network).
 */
export const buildApp = ({
  redis = { ping: async () => "PONG" },
  env: overrides,
  razorpay = createRazorpayMock().client,
  payments,
} = {}) =>
  createApp({
    env: overrides ? loadEnv({ ...TEST_ENV, ...overrides }) : env,
    redis,
    razorpay,
    ...(payments ? { payments } : {}),
  });

/**
 * Creates a user directly in the DB, with an open session like a real login (a refresh-token
 * family), and returns an Authorization header carrying that session's id (`sid`), as the API's own
 * tokens do. `sid` is the session, for tests that end it.
 */
export async function userWithAuth(
  role,
  email = `${role}-${new mongoose.Types.ObjectId()}@example.com`,
) {
  const { User } = await import("../src/modules/auth/user.model.js");
  const user = await User.create({ email, name: role, role, passwordHash: "unused" });
  const { headers, sid } = await openSession(user);
  return { user, headers, sid };
}

/** Another session for an existing user (a second device). */
export async function openSession(user, role = user.role) {
  const crypto = await import("node:crypto");
  const { RefreshToken } = await import("../src/modules/auth/refreshToken.model.js");
  const jwt = (await import("jsonwebtoken")).default;
  const sid = crypto.randomUUID();
  await RefreshToken.create({
    userId: user._id,
    familyId: sid,
    tokenHash: crypto.randomBytes(32).toString("hex"),
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const token = jwt.sign({ role, sid }, env.JWT_ACCESS_SECRET, {
    subject: String(user._id),
    expiresIn: "10m",
  });
  return { sid, token, headers: { Authorization: `Bearer ${token}` } };
}

const DAY = 86_400_000;

/**
 * Builds a published event (one section, rows x seatsPerRow seats) through the real API.
 * @returns {Promise<{ org: object, eventId: string, sectionId: string, seatIds: string[] }>}
 */
export async function createPublishedEvent(app, { rows = 2, seatsPerRow = 5, ...over } = {}) {
  const org = await userWithAuth("organizer");
  const post = (path, body) => request(app).post(`/api/v1${path}`).set(org.headers).send(body);
  const ev = (
    await post("/events", {
      title: "Show",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY),
      salesOpenAt: new Date(Date.now() - DAY),
      salesCloseAt: new Date(Date.now() + 29 * DAY),
      ...over,
    })
  ).body.event;
  const sec = (
    await post(`/events/${ev._id}/sections`, { name: "Gold", priceCents: 150000, color: "#ffcc00" })
  ).body.section;
  await post(`/events/${ev._id}/seat-map`, {
    sections: [{ sectionId: sec._id, rows, seatsPerRow }],
  });
  await post(`/events/${ev._id}/publish`);
  const seats = (await request(app).get(`/api/v1/events/${ev._id}/seats`)).body.seats;
  return { org, eventId: ev._id, sectionId: sec._id, seatIds: seats.map((s) => s.seatId) };
}
