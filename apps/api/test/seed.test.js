import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { startDb, stopDb, buildApp } from "./helpers.js";
import { seedDemoEvent, DEMO_ORGANIZER } from "../src/scripts/seed.js";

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
});
