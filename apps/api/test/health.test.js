import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { startDb, stopDb, buildApp } from "./helpers.js";

beforeAll(startDb);
afterAll(stopDb);

describe("health", () => {
  it("/healthz is always ok", async () => {
    expect((await request(buildApp()).get("/healthz")).status).toBe(200);
  });
  it("/readyz is 200 when Mongo and Redis respond", async () => {
    const res = await request(buildApp()).get("/readyz");
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ mongo: true, redis: true });
  });
  it("/readyz is 503 when Redis is down", async () => {
    const down = {
      ping: async () => {
        throw new Error("down");
      },
    };
    const res = await request(buildApp(down)).get("/readyz");
    expect(res.status).toBe(503);
    expect(res.body.checks.redis).toBe(false);
  });
});
