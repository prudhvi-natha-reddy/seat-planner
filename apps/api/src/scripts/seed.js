// Usage: node src/scripts/seed.js
// Creates (or resets) the public demo: one organizer and one published 2,000-seat event.
// Safe to run repeatedly, so it can also run on a schedule to reset the demo.
import { fileURLToPath } from "node:url";
import argon2 from "argon2";
import { loadMongoUri } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import { User } from "../modules/auth/user.model.js";
import { Event } from "../modules/events/event.model.js";
import { Section } from "../modules/events/section.model.js";
import { Seat } from "../modules/seats/seat.model.js";
import { SeatHold } from "../modules/holds/seatHold.model.js";
import { Order } from "../modules/orders/order.model.js";
import { Ticket } from "../modules/tickets/ticket.model.js";
import { EventStaff } from "../modules/staff/eventStaff.model.js";
import { eventsService } from "../modules/events/events.service.js";
import { assertDemoSeedAllowed } from "../lib/demoGuard.js";

// Fixed, public demo credentials. Never reuse this password anywhere real.
export const DEMO_ORGANIZER = {
  email: "organizer@demo.test",
  password: "demo-password-123",
  name: "Demo Organizer",
};
export const DEMO_STAFF = {
  email: "staff@demo.test",
  password: "demo-password-123",
  name: "Demo Gate Staff",
};
export const DEMO_ADMIN = {
  email: "admin@demo.test",
  password: "demo-password-123",
  name: "Demo Admin",
};
export const DEMO_EVENT_TITLE = "Demo Concert: Live at the Arena";

const DAY = 86_400_000;

async function ensureUser({ email, password, name }, role) {
  const existing = await User.findOne({ email });
  if (existing) return existing;
  return User.create({ email, name, role, passwordHash: await argon2.hash(password) });
}

export async function seedDemoEvent() {
  // Never against production, whatever NODE_ENV says (see lib/demoGuard.js).
  await assertDemoSeedAllowed();
  const organizer = await ensureUser(DEMO_ORGANIZER, "organizer");
  await ensureUser(DEMO_ADMIN, "admin");
  // Gate staff are `user` accounts with an assignment to the event (below), not a role.
  const staff = await ensureUser(DEMO_STAFF, "user");

  // Reset: remove any previous demo event and everything hanging off it.
  const old = await Event.find({ organizerId: organizer._id, title: DEMO_EVENT_TITLE });
  const oldIds = old.map((e) => e._id);
  const byEvent = { eventId: { $in: oldIds } };
  await Promise.all([
    Seat.deleteMany(byEvent),
    Section.deleteMany(byEvent),
    SeatHold.deleteMany(byEvent),
    Order.deleteMany(byEvent),
    Ticket.deleteMany(byEvent),
    EventStaff.deleteMany(byEvent),
    Event.deleteMany({ _id: { $in: oldIds } }),
  ]);

  const now = Date.now();
  const event = await eventsService.createEvent(organizer._id, {
    title: DEMO_EVENT_TITLE,
    description: "A demo event with 2,000 seats. Pick seats, hold them and try to book.",
    venue: "Demo Arena",
    startsAt: new Date(now + 30 * DAY),
    salesOpenAt: new Date(now - DAY),
    salesCloseAt: new Date(now + 29 * DAY),
  });

  // Prices in paise: Rs 5000, 2500, 1000. Sequential so the tiers keep this order (they are listed
  // by creation time; parallel inserts could share a timestamp and come back shuffled).
  const vip = await eventsService.addSection(event, {
    name: "VIP",
    priceCents: 500_000,
    color: "#e5432b",
  });
  const standard = await eventsService.addSection(event, {
    name: "Standard",
    priceCents: 250_000,
    color: "#edb230",
  });
  const economy = await eventsService.addSection(event, {
    name: "Economy",
    priceCents: 100_000,
    color: "#5f8f72",
  });

  // 10x20 + 30x30 + 30x30 = 200 + 900 + 900 = 2,000 seats
  await eventsService.generateSeatMap(event, {
    sections: [
      { sectionId: String(vip._id), rows: 10, seatsPerRow: 20 },
      { sectionId: String(standard._id), rows: 30, seatsPerRow: 30 },
      { sectionId: String(economy._id), rows: 30, seatsPerRow: 30 },
    ],
  });
  // The demo gate account can scan this event from day one (Phase 8 scanner).
  await EventStaff.create({ eventId: event._id, staffId: staff._id, assignedBy: organizer._id });
  return eventsService.publish(event);
}

// Run only when executed directly (not when imported by tests). It prints the demo logins: the seed
// cannot run against production, so they are never printed there.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await connectDb(loadMongoUri());
  const event = await seedDemoEvent();
  console.log(
    `Seeded "${event.title}" (${event._id}). Logins (password ${DEMO_ORGANIZER.password}): ` +
      `organizer ${DEMO_ORGANIZER.email}, staff ${DEMO_STAFF.email}, admin ${DEMO_ADMIN.email}`,
  );
  await disconnectDb();
}
