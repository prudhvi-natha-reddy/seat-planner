import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { startDb, stopDb, clearDb, buildApp, userWithAuth } from "./helpers.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const DAY = 86_400_000;
const eventBody = (over = {}) => ({
  title: "Rock Night",
  description: "Loud",
  venue: "Big Hall",
  startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
  salesOpenAt: new Date(Date.now() - DAY).toISOString(),
  salesCloseAt: new Date(Date.now() + 29 * DAY).toISOString(),
  ...over,
});
const section = { name: "Gold", priceCents: 150000, color: "#ffcc00" };

const post = (path, headers, body) => request(app).post(`/api/v1${path}`).set(headers).send(body);

/** Creates a draft event with one section and a seat map; returns ids. */
async function setupEvent(headers, { rows = 2, seatsPerRow = 3, publish = false } = {}) {
  const ev = (await post("/events", headers, eventBody())).body.event;
  const sec = (await post(`/events/${ev._id}/sections`, headers, section)).body.section;
  await post(`/events/${ev._id}/seat-map`, headers, {
    sections: [{ sectionId: sec._id, rows, seatsPerRow }],
  });
  if (publish) await post(`/events/${ev._id}/publish`, headers);
  return { eventId: ev._id, sectionId: sec._id };
}

describe("organizer CRUD and permissions", () => {
  it("lets an organizer create a draft; buyers and anonymous users cannot", async () => {
    const org = await userWithAuth("organizer");
    const buyer = await userWithAuth("buyer");
    const ok = await post("/events", org.headers, eventBody());
    expect(ok.status).toBe(201);
    expect(ok.body.event.status).toBe("draft");
    expect((await post("/events", buyer.headers, eventBody())).status).toBe(403);
    expect((await post("/events", {}, eventBody())).status).toBe(401);
  });

  it("rejects invalid input and impossible dates", async () => {
    const org = await userWithAuth("organizer");
    expect((await post("/events", org.headers, { title: "" })).status).toBe(400);
    const bad = await post(
      "/events",
      org.headers,
      eventBody({ salesCloseAt: new Date(Date.now() + 40 * DAY).toISOString() }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_DATES");
  });

  it("owner can PATCH; status cannot be changed through PATCH", async () => {
    const org = await userWithAuth("organizer");
    const ev = (await post("/events", org.headers, eventBody())).body.event;
    const res = await request(app)
      .patch(`/api/v1/events/${ev._id}`)
      .set(org.headers)
      .send({ title: "New", status: "published" });
    expect(res.status).toBe(200);
    expect(res.body.event.title).toBe("New");
    expect(res.body.event.status).toBe("draft");
  });

  it("another organizer cannot edit, add sections, generate seats or publish (404, no IDOR)", async () => {
    const a = await userWithAuth("organizer");
    const b = await userWithAuth("organizer");
    const { eventId, sectionId } = await setupEvent(a.headers);
    expect(
      (await request(app).patch(`/api/v1/events/${eventId}`).set(b.headers).send({ title: "Hack" }))
        .status,
    ).toBe(404);
    expect((await post(`/events/${eventId}/sections`, b.headers, section)).status).toBe(404);
    expect(
      (
        await post(`/events/${eventId}/seat-map`, b.headers, {
          sections: [{ sectionId, rows: 1, seatsPerRow: 1 }],
        })
      ).status,
    ).toBe(404);
    expect((await post(`/events/${eventId}/publish`, b.headers)).status).toBe(404);
  });

  it("returns 404 for a malformed event id", async () => {
    const org = await userWithAuth("organizer");
    expect(
      (await request(app).patch("/api/v1/events/not-an-id").set(org.headers).send({ title: "x" }))
        .status,
    ).toBe(404);
  });
});

describe("seat map and publish rules", () => {
  it("generates seats and replaces them when regenerated on a draft", async () => {
    const org = await userWithAuth("organizer");
    const { eventId, sectionId } = await setupEvent(org.headers, { rows: 2, seatsPerRow: 3 });
    const again = await post(`/events/${eventId}/seat-map`, org.headers, {
      sections: [{ sectionId, rows: 1, seatsPerRow: 4 }],
    });
    expect(again.body.seatCount).toBe(4);
    const { Seat } = await import("../src/modules/seats/seat.model.js");
    expect(await Seat.countDocuments({ eventId })).toBe(4);
  });

  it("rejects a section from another event and oversize maps", async () => {
    const org = await userWithAuth("organizer");
    const one = await setupEvent(org.headers);
    const two = await setupEvent(org.headers);
    const foreign = await post(`/events/${one.eventId}/seat-map`, org.headers, {
      sections: [{ sectionId: two.sectionId, rows: 1, seatsPerRow: 1 }],
    });
    expect(foreign.body.error.code).toBe("INVALID_SECTION");
    const big = await post(`/events/${one.eventId}/seat-map`, org.headers, {
      sections: [{ sectionId: one.sectionId, rows: 100, seatsPerRow: 100 }],
    });
    expect(big.body.error.code).toBe("TOO_MANY_SEATS");
  });

  it("refuses to publish without sections or seats", async () => {
    const org = await userWithAuth("organizer");
    const ev = (await post("/events", org.headers, eventBody())).body.event;
    expect((await post(`/events/${ev._id}/publish`, org.headers)).body.error.code).toBe(
      "NOT_PUBLISHABLE",
    );
    await post(`/events/${ev._id}/sections`, org.headers, section);
    expect((await post(`/events/${ev._id}/publish`, org.headers)).body.error.code).toBe(
      "NOT_PUBLISHABLE",
    );
  });

  it("after publish: seat map, sections and re-publish are rejected with 409", async () => {
    const org = await userWithAuth("organizer");
    const { eventId, sectionId } = await setupEvent(org.headers, { publish: true });
    const regen = await post(`/events/${eventId}/seat-map`, org.headers, {
      sections: [{ sectionId, rows: 1, seatsPerRow: 1 }],
    });
    expect(regen.status).toBe(409);
    expect((await post(`/events/${eventId}/sections`, org.headers, section)).status).toBe(409);
    expect((await post(`/events/${eventId}/publish`, org.headers)).status).toBe(409);
  });
});

describe("public browsing", () => {
  it("lists only published events, with search and pagination", async () => {
    const org = await userWithAuth("organizer");
    await setupEvent(org.headers, { publish: true });
    await post("/events", org.headers, eventBody({ title: "Secret Draft" }));
    const list = await request(app).get("/api/v1/events");
    expect(list.status).toBe(200);
    expect(list.body.items.map((e) => e.title)).toEqual(["Rock Night"]);
    expect((await request(app).get("/api/v1/events?q=rock")).body.total).toBe(1);
    expect((await request(app).get("/api/v1/events?q=jazz")).body.total).toBe(0);
    expect((await request(app).get("/api/v1/events?q=.*")).body.total).toBe(0); // regex chars are literal
    expect((await request(app).get("/api/v1/events?limit=1000")).status).toBe(400);
  });

  it("hides draft detail and seats from the public, shows them to the owner", async () => {
    const org = await userWithAuth("organizer");
    const other = await userWithAuth("organizer");
    const { eventId } = await setupEvent(org.headers);
    expect((await request(app).get(`/api/v1/events/${eventId}`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/events/${eventId}/seats`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/events/${eventId}`).set(other.headers)).status).toBe(
      404,
    );
    expect((await request(app).get(`/api/v1/events/${eventId}`).set(org.headers)).status).toBe(200);
  });

  it("returns detail with sections and prices for a published event", async () => {
    const org = await userWithAuth("organizer");
    const { eventId } = await setupEvent(org.headers, { publish: true });
    const res = await request(app).get(`/api/v1/events/${eventId}`);
    expect(res.status).toBe(200);
    expect(res.body.sections[0]).toMatchObject({ name: "Gold", priceCents: 150000 });
  });

  it("returns every seat with status available", async () => {
    const org = await userWithAuth("organizer");
    const { eventId } = await setupEvent(org.headers, { rows: 2, seatsPerRow: 3, publish: true });
    const res = await request(app).get(`/api/v1/events/${eventId}/seats`);
    expect(res.body.seats).toHaveLength(6);
    expect(res.body.seats.every((s) => s.status === "available")).toBe(true);
    expect(res.body.seats[0]).toEqual(
      expect.objectContaining({
        seatId: expect.any(String),
        rowLabel: "A",
        seatNumber: 1,
        x: 0,
        y: 0,
      }),
    );
  });
});
