import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { startDb, stopDb, buildApp } from "./helpers.js";
import { seedDemoEvent, DEMO_ORGANIZER, DEMO_STAFF } from "../src/scripts/seed.js";

beforeAll(startDb);
afterAll(stopDb);

describe("seed script", () => {
  it("creates a published event whose /seats returns all 2,000 seats", async () => {
    const app = buildApp();
    const event = await seedDemoEvent();
    const res = await request(app).get(`/api/v1/events/${event._id}/seats`);
    expect(res.status).toBe(200);
    expect(res.body.seats).toHaveLength(2000);
    const detail = await request(app).get(`/api/v1/events/${event._id}`);
    expect(detail.body.sections).toHaveLength(3);
  });

  it("is repeatable: re-running resets instead of duplicating", async () => {
    const app = buildApp();
    await seedDemoEvent();
    await seedDemoEvent();
    const list = await request(app).get("/api/v1/events");
    expect(list.body.total).toBe(1);
  });

  it("demo organizer can log in", async () => {
    const app = buildApp();
    await seedDemoEvent();
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: DEMO_ORGANIZER.email, password: DEMO_ORGANIZER.password });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("organizer");
  });

  it("demo gate staff (a user account) can log in and is assigned to the demo event; tiers keep their order", async () => {
    const app = buildApp();
    const event = await seedDemoEvent();
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: DEMO_STAFF.email, password: DEMO_STAFF.password });
    expect(login.body.user.role).toBe("user");
    const cookie = login.headers["set-cookie"].map((c) => c.split(";")[0]).join("; ");
    const mine = await request(app).get("/api/v1/me/assignments").set("Cookie", cookie);
    expect(mine.body.events.map((e) => e._id)).toEqual([String(event._id)]);
    const detail = await request(app).get(`/api/v1/events/${event._id}`);
    expect(detail.body.sections.map((s) => s.name)).toEqual(["VIP", "Standard", "Economy"]);
  });
});
