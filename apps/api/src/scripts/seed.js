// Usage: node src/scripts/seed.js
// Creates (or resets) the public demo: one organizer and one published 2,000-seat event.
// Safe to run repeatedly, so it can also run on a schedule to reset the demo.
import { fileURLToPath } from "node:url";
import argon2 from "argon2";
import { loadEnv } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import { User } from "../modules/auth/user.model.js";
import { Event } from "../modules/events/event.model.js";
import { Section } from "../modules/events/section.model.js";
import { Seat } from "../modules/seats/seat.model.js";
import { eventsService } from "../modules/events/events.service.js";

// Fixed, public demo credentials. Never reuse this password anywhere real.
export const DEMO_ORGANIZER = {
  email: "organizer@demo.test",
  password: "demo-password-123",
  name: "Demo Organizer",
};
export const DEMO_EVENT_TITLE = "Demo Concert: Live at the Arena";

const DAY = 86_400_000;

export async function seedDemoEvent() {
  let organizer = await User.findOne({ email: DEMO_ORGANIZER.email });
  if (!organizer) {
    organizer = await User.create({
      email: DEMO_ORGANIZER.email,
      name: DEMO_ORGANIZER.name,
      role: "organizer",
      passwordHash: await argon2.hash(DEMO_ORGANIZER.password),
    });
  }

  // Reset: remove any previous demo event and everything hanging off it.
  const old = await Event.find({ organizerId: organizer._id, title: DEMO_EVENT_TITLE });
  const oldIds = old.map((e) => e._id);
  await Promise.all([
    Seat.deleteMany({ eventId: { $in: oldIds } }),
    Section.deleteMany({ eventId: { $in: oldIds } }),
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

  // Prices in paise: Rs 5000, 2500, 1000.
  const [vip, standard, economy] = await Promise.all([
    eventsService.addSection(event, { name: "VIP", priceCents: 500_000, color: "#d4a017" }),
    eventsService.addSection(event, { name: "Standard", priceCents: 250_000, color: "#2563eb" }),
    eventsService.addSection(event, { name: "Economy", priceCents: 100_000, color: "#16a34a" }),
  ]);

  // 10x20 + 30x30 + 30x30 = 200 + 900 + 900 = 2,000 seats
  await eventsService.generateSeatMap(event, {
    sections: [
      { sectionId: String(vip._id), rows: 10, seatsPerRow: 20 },
      { sectionId: String(standard._id), rows: 30, seatsPerRow: 30 },
      { sectionId: String(economy._id), rows: 30, seatsPerRow: 30 },
    ],
  });
  return eventsService.publish(event);
}

// Run only when executed directly (not when imported by tests).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = loadEnv();
  await connectDb(env.MONGO_URI);
  const event = await seedDemoEvent();
  console.log(
    `Seeded "${event.title}" (${event._id}). Organizer login: ${DEMO_ORGANIZER.email} / ${DEMO_ORGANIZER.password}`,
  );
  await disconnectDb();
}
