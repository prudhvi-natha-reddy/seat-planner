import { describe, it, expect } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import jwt from "jsonwebtoken";
import request from "supertest";
import { authenticate } from "../src/middleware/auth.js";
import { requireRole } from "../src/middleware/requireRole.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { env } from "./helpers.js";

// A unit test of the role rule, without a database: the session check (tested in security.test.js)
// is replaced by one that says "open".
const sessionOpen = async () => true;
const app = express();
app.use(cookieParser());
app.get(
  "/organizer-only",
  authenticate(env.JWT_ACCESS_SECRET, { sessionOpen }),
  requireRole("organizer"),
  (_q, r) => r.json({ ok: true }),
);
app.use(errorHandler);

const tokenFor = (role) =>
  jwt.sign({ role }, env.JWT_ACCESS_SECRET, { subject: "u1", expiresIn: "5m" });
const get = (role) =>
  request(app)
    .get("/organizer-only")
    .set("Authorization", `Bearer ${tokenFor(role)}`);

describe("requireRole", () => {
  it("allows the listed role", async () => {
    expect((await get("organizer")).status).toBe(200);
  });
  it("forbids every other role with 403, admin included (no bypass)", async () => {
    expect((await get("buyer")).status).toBe(403);
    expect((await get("staff")).status).toBe(403);
    expect((await get("admin")).status).toBe(403);
  });
  it("401 without a token, and for a token signed with the wrong secret", async () => {
    expect((await request(app).get("/organizer-only")).status).toBe(401);
    const forged = jwt.sign({ role: "admin" }, "x".repeat(40), { subject: "u1" });
    expect(
      (await request(app).get("/organizer-only").set("Authorization", `Bearer ${forged}`)).status,
    ).toBe(401);
  });
});
