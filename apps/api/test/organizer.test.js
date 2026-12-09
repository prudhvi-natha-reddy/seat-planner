import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { Seat } from "../src/modules/seats/seat.model.js";

let app;
beforeAll(async () => {
  await startDb();
  app = buildApp();
});
afterAll(stopDb);
beforeEach(clearDb);

const DAY = 86_400_000;
const api = (method, path, headers = {}, body = undefined) => {
  const req = request(app)[method](`/api/v1${path}`);
  return req.set(headers).send(body);
};

/** A draft event with two tiers and a seat map covering both. */
async function draftWithMap(org) {
  const ev = (
    await api("post", "/events", org.headers, {
      title: "Draft Show",
      venue: "Hall",
      startsAt: new Date(Date.now() + 30 * DAY),
      salesOpenAt: new Date(Date.now() - DAY),
      salesCloseAt: new Date(Date.now() + 29 * DAY),
    })
  ).body.event;
  const gold = (
    await api("post", `/events/${ev._id}/sections`, org.headers, {
      name: "Gold",
      priceCents: 1000,
      color: "#e5432b",
    })
  ).body.section;
  const silver = (
    await api("post", `/events/${ev._id}/sections`, org.headers, {
      name: "Silver",
      priceCents: 500,
      color: "#edb230",
    })
  ).body.section;
  await api("post", `/events/${ev._id}/seat-map`, org.headers, {
    sections: [
      { sectionId: gold._id, rows: 2, seatsPerRow: 3 },
      { sectionId: silver._id, rows: 1, seatsPerRow: 4 },
    ],
  });
  return { eventId: ev._id, gold, silver };
}

describe("GET /me/events", () => {
  it("lists only the caller's events, drafts included, newest first, with counts", async () => {
    const org = await userWithAuth("organizer");
    const other = await userWithAuth("organizer");
    await createPublishedEvent(app); // someone else's
    const draft = await draftWithMap(org);
    await draftWithMap(other);
    const res = await api("get", "/me/events", org.headers);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      _id: draft.eventId,
      status: "draft",
      seatCount: 10,
      tierCount: 2,
    });
  });

  it("is for organizers only", async () => {
    const buyer = await userWithAuth("user");
    expect((await api("get", "/me/events", buyer.headers)).status).toBe(403);
    expect((await api("get", "/me/events")).status).toBe(401);
  });
});

describe("editing price tiers", () => {
  it("owner can rename and reprice a tier on a draft", async () => {
    const org = await userWithAuth("organizer");
    const { eventId, gold } = await draftWithMap(org);
    const res = await api("patch", `/events/${eventId}/sections/${gold._id}`, org.headers, {
      name: "Platinum",
      priceCents: 2500,
    });
    expect(res.status).toBe(200);
    expect(res.body.section).toMatchObject({
      name: "Platinum",
      priceCents: 2500,
      color: "#e5432b",
    });
  });

  it("rejects empty and invalid updates", async () => {
    const org = await userWithAuth("organizer");
    const { eventId, gold } = await draftWithMap(org);
    expect(
      (await api("patch", `/events/${eventId}/sections/${gold._id}`, org.headers, {})).status,
    ).toBe(400);
    expect(
      (
        await api("patch", `/events/${eventId}/sections/${gold._id}`, org.headers, {
          priceCents: 1.5,
        })
      ).status,
    ).toBe(400);
  });

  it("deleting a tier removes its seats too (no seat is left without a price)", async () => {
    const org = await userWithAuth("organizer");
    const { eventId, gold } = await draftWithMap(org);
    expect(
      (await api("delete", `/events/${eventId}/sections/${gold._id}`, org.headers)).status,
    ).toBe(204);
    expect(await Seat.countDocuments({ eventId, sectionId: gold._id })).toBe(0);
    expect(await Seat.countDocuments({ eventId })).toBe(4);
  });

  it("another organizer, a foreign tier id and a malformed id all get 404", async () => {
    const org = await userWithAuth("organizer");
    const other = await userWithAuth("organizer");
    const { eventId, gold } = await draftWithMap(org);
    const theirs = await draftWithMap(other);
    expect(
      (await api("patch", `/events/${eventId}/sections/${gold._id}`, other.headers, { name: "X" }))
        .status,
    ).toBe(404);
    expect(
      (
        await api("patch", `/events/${eventId}/sections/${theirs.gold._id}`, org.headers, {
          name: "X",
        })
      ).status,
    ).toBe(404);
    expect((await api("delete", `/events/${eventId}/sections/not-an-id`, org.headers)).status).toBe(
      404,
    );
    expect(
      (
        await api(
          "delete",
          `/events/${eventId}/sections/${new mongoose.Types.ObjectId()}`,
          org.headers,
        )
      ).status,
    ).toBe(404);
  });

  it("tiers are locked after publish", async () => {
    const { org, eventId, sectionId } = await createPublishedEvent(app);
    expect(
      (await api("patch", `/events/${eventId}/sections/${sectionId}`, org.headers, { name: "X" }))
        .status,
    ).toBe(409);
    expect(
      (await api("delete", `/events/${eventId}/sections/${sectionId}`, org.headers)).status,
    ).toBe(409);
  });
});

describe("publish rules", () => {
  it("refuses to publish while a tier has no seats", async () => {
    const org = await userWithAuth("organizer");
    const { eventId } = await draftWithMap(org);
    await api("post", `/events/${eventId}/sections`, org.headers, {
      name: "Balcony",
      priceCents: 300,
      color: "#5f8f72",
    });
    const res = await api("post", `/events/${eventId}/publish`, org.headers);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/Balcony/);
  });
});

describe("event staff", () => {
  it("owner gives a user account gate access by email, lists and removes it (D1)", async () => {
    const org = await userWithAuth("organizer");
    const staff = await userWithAuth("user", "gate@example.com");
    const { eventId } = await draftWithMap(org);

    const add = await api("post", `/events/${eventId}/staff`, org.headers, {
      email: "  GATE@example.com ",
    });
    expect(add.status).toBe(201);
    expect(add.body.staff).toMatchObject({
      staffId: String(staff.user._id),
      email: "gate@example.com",
    });

    const list = await api("get", `/events/${eventId}/staff`, org.headers);
    expect(list.body.staff.map((s) => s.email)).toEqual(["gate@example.com"]);

    expect(
      (await api("delete", `/events/${eventId}/staff/${staff.user._id}`, org.headers)).status,
    ).toBe(204);
    expect((await api("get", `/events/${eventId}/staff`, org.headers)).body.staff).toEqual([]);
    expect(
      (await api("delete", `/events/${eventId}/staff/${staff.user._id}`, org.headers)).status,
    ).toBe(404);
  });

  it("assigning the same person twice is a 409", async () => {
    const org = await userWithAuth("organizer");
    await userWithAuth("user", "gate@example.com");
    const { eventId } = await draftWithMap(org);
    await api("post", `/events/${eventId}/staff`, org.headers, { email: "gate@example.com" });
    const again = await api("post", `/events/${eventId}/staff`, org.headers, {
      email: "gate@example.com",
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ALREADY_ASSIGNED");
  });

  it("organizer, admin and unknown emails get the same 404; any user account can be assigned (D1, D3)", async () => {
    const org = await userWithAuth("organizer");
    await userWithAuth("organizer", "promoter@example.com");
    await userWithAuth("admin", "ops@example.com");
    await userWithAuth("user", "fan@example.com");
    const { eventId } = await draftWithMap(org);
    const assign = (email) => api("post", `/events/${eventId}/staff`, org.headers, { email });
    const unknown = await assign("nobody@example.com");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("STAFF_NOT_FOUND");
    for (const email of ["promoter@example.com", "ops@example.com", org.user.email]) {
      const res = await assign(email);
      expect(res.status, email).toBe(404);
      expect(res.body, email).toEqual(unknown.body);
    }
    // D3 (accepted): a user account is found, so the form reveals that the email has one, as
    // sign-up already does (SR-16).
    expect((await assign("fan@example.com")).status).toBe(201);
    expect((await api("get", `/events/${eventId}/staff`, org.headers)).body.staff).toHaveLength(1);
  });

  it("another organizer cannot see or change the staff list", async () => {
    const org = await userWithAuth("organizer");
    const other = await userWithAuth("organizer");
    await userWithAuth("user", "gate@example.com");
    const { eventId } = await draftWithMap(org);
    expect((await api("get", `/events/${eventId}/staff`, other.headers)).status).toBe(404);
    expect(
      (await api("post", `/events/${eventId}/staff`, other.headers, { email: "gate@example.com" }))
        .status,
    ).toBe(404);
  });

  it("a user sees only the events they are assigned to; others see none", async () => {
    const org = await userWithAuth("organizer");
    const gate = await userWithAuth("user", "gate@example.com");
    const otherGate = await userWithAuth("user", "other@example.com");
    const one = await draftWithMap(org);
    await draftWithMap(org);
    await api("post", `/events/${one.eventId}/staff`, org.headers, { email: "gate@example.com" });

    const mine = await api("get", "/me/assignments", gate.headers);
    expect(mine.status).toBe(200);
    expect(mine.body.events.map((e) => e._id)).toEqual([one.eventId]);
    expect((await api("get", "/me/assignments", otherGate.headers)).body.events).toEqual([]);
  });

  it("assignments are for user accounts only: organizers and admins are refused", async () => {
    for (const role of ["organizer", "admin"]) {
      const who = await userWithAuth(role);
      expect((await api("get", "/me/assignments", who.headers)).status, role).toBe(403);
    }
  });
});
