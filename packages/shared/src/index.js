import { z } from "zod";

export const ROLES = ["buyer", "organizer", "staff", "admin"];

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

// ---- Events & seats (Phase 2) ----

export const EVENT_STATUSES = ["draft", "published", "cancelled"];
/** Hard caps so one request cannot generate millions of documents. */
export const SEAT_LIMITS = { MAX_SEATS_PER_EVENT: 5000, MAX_ROWS: 100, MAX_SEATS_PER_ROW: 100 };
export const MAX_PAGE_SIZE = 50;

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");

export const eventCreateSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).default(""),
  venue: z.string().trim().min(1).max(160),
  startsAt: z.coerce.date(),
  salesOpenAt: z.coerce.date(),
  salesCloseAt: z.coerce.date(),
});

/** Status is deliberately absent: it only changes through publish. */
export const eventUpdateSchema = eventCreateSchema.partial();

export const sectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  /** Minor currency units (paise). Integer, never a float. */
  priceCents: z.number().int().min(0).max(100_000_000),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour like #3366ff"),
});

export const seatMapSchema = z.object({
  sections: z
    .array(
      z.object({
        sectionId: objectId,
        rows: z.number().int().min(1).max(SEAT_LIMITS.MAX_ROWS),
        seatsPerRow: z.number().int().min(1).max(SEAT_LIMITS.MAX_SEATS_PER_ROW),
      }),
    )
    .min(1)
    .max(50)
    .refine((s) => new Set(s.map((x) => x.sectionId)).size === s.length, "Duplicate sectionId"),
});

export const eventListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

// ---- Orders (Phase 3) ----

export const ORDER_STATUSES = [
  "PENDING",
  "PAYMENT_IN_PROGRESS",
  "PAID",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
];
export const MAX_SEATS_PER_ORDER = 6;
export const HOLD_TTL_SECONDS = 300;

export const holdCreateSchema = z.object({
  seatIds: z
    .array(objectId)
    .min(1)
    .max(MAX_SEATS_PER_ORDER)
    .refine((ids) => new Set(ids).size === ids.length, "Duplicate seatId"),
});

/** Server-side total: sum of integer minor units. Lives here so web and api share one definition. */
export const sumCents = (items) => items.reduce((n, it) => n + it.priceCents, 0);
