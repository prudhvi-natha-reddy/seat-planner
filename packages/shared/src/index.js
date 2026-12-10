import { z } from "zod";

/**
 * The three global roles (Upgrade U1). Gate access is not a role: it is an event-specific
 * assignment (`eventstaffs`) held by a `user` account.
 */
export const ROLES = ["user", "organizer", "admin"];
/**
 * Role names used before U1 and the role each one became. Kept for the migration script, for
 * access tokens issued before the migration (they live 15 minutes), and to label old audit rows.
 */
export const LEGACY_ROLE_MAP = Object.freeze({ buyer: "user", staff: "user" });
/** The current name for a role, mapping a legacy name (buyer, staff) to `user`. */
export const normalizeRole = (role) =>
  Object.hasOwn(LEGACY_ROLE_MAP, role) ? LEGACY_ROLE_MAP[role] : role;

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

/** Purchase limit per buyer per event (anti-scalping): organizers pick 1-20, default 6. */
export const PURCHASE_LIMIT = { DEFAULT: 6, MIN: 1, MAX: 20 };

export const eventCreateSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000).default(""),
  venue: z.string().trim().min(1).max(160),
  startsAt: z.coerce.date(),
  salesOpenAt: z.coerce.date(),
  salesCloseAt: z.coerce.date(),
  maxTicketsPerBuyer: z
    .number()
    .int()
    .min(PURCHASE_LIMIT.MIN)
    .max(PURCHASE_LIMIT.MAX)
    .default(PURCHASE_LIMIT.DEFAULT),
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

// ---- Holds & tickets (Phase 4) ----

/** Order statuses that keep a seat reserved for the buyer (one such order per user per event). */
export const ACTIVE_HOLD_STATUSES = ["PENDING", "PAYMENT_IN_PROGRESS"];
export const TICKET_STATUSES = ["VALID", "USED", "CANCELLED"];

/** Client-generated retry key: a UUID is typical; anything URL-safe of sensible length is accepted. */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, "Idempotency-Key must be 8-128 characters of A-Z a-z 0-9 _ -");

// ---- Organizer tools (Phase 5) ----

export { generateSeats, rowLabel, SEAT_SPACING, SECTION_GAP } from "./seatMap.js";

/**
 * Tier colours offered in the organizer UI: muted, print-like, and distinct from the seat-status
 * colours (ink = selected, hatched beige = held, grey = sold). The API still accepts any hex colour.
 */
export const SECTION_COLORS = [
  { name: "Tomato", hex: "#e5432b" },
  { name: "Mustard", hex: "#edb230" },
  { name: "Sage", hex: "#5f8f72" },
  { name: "Clay", hex: "#c47a52" },
  { name: "Slate", hex: "#5e7387" },
  { name: "Rose", hex: "#d98c8c" },
];

export const MAX_STAFF_PER_EVENT = 50;

export const sectionUpdateSchema = sectionCreateSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const staffAssignSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});

// ---- Payments and tickets (Phase 7) ----

/** Why an order that was paid for got its money back instead of tickets. */
export const REFUND_REASONS = [
  "SEATS_TAKEN",
  "AMOUNT_MISMATCH",
  "EVENT_UNAVAILABLE",
  "PURCHASE_LIMIT", // the payment would have taken the buyer past the event's ticket limit
  "SUPPORT", // an admin refunded a paid order (whole order, written reason in the audit log)
];
/**
 * A refund's life, forward only:
 *   PENDING     decided and queued in the outbox, not yet at Razorpay
 *   PROCESSING  Razorpay accepted it and is still processing it
 *   SUCCEEDED   Razorpay reports it processed (money on its way back)
 *   FAILED      Razorpay reports it failed, or the outbox ran out of retries
 * PENDING -> PROCESSING -> SUCCEEDED, PENDING/PROCESSING -> FAILED. The only way back is an admin
 * retry, FAILED -> PENDING. (A Razorpay "processed" report wins over FAILED: it is the truth.)
 */
export const REFUND_STATUSES = ["PENDING", "PROCESSING", "SUCCEEDED", "FAILED"];
/**
 * Why an extra payment on an order (the buyer paid twice) is refunded. Recorded with the payment on
 * the order (`extraPayments`), not as the order's own refund: the order keeps the payment that
 * settled it. Same refund states as above.
 */
export const EXTRA_PAYMENT_REFUND_REASONS = ["DUPLICATE_PAYMENT"];

/** What Razorpay Checkout hands the browser after a successful payment (field names are theirs). */
export const paymentVerifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]{1,40}$/),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{1,40}$/),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
});

// ---- Admin (Phase 8) ----

/** Every admin action that changes something. Each one writes exactly one audit record. */
export const AUDIT_ACTIONS = [
  "ROLE_CHANGED",
  "APPLICATION_APPROVED",
  "APPLICATION_REJECTED",
  "HOLD_RELEASED",
  "ORDER_REFUNDED",
  "REFUND_RETRIED",
];
export const AUDIT_TARGETS = ["user", "application", "order"];
export const MAX_REASON_LENGTH = 500;

/** The written reason every admin action requires (stored in the audit log). */
export const reasonSchema = z
  .string()
  .trim()
  .min(3, "Give a reason (at least 3 characters)")
  .max(MAX_REASON_LENGTH);

// ---- Gate (Phase 8) ----

/** What a scan can say. Business outcomes, so all of them are HTTP 200. */
export const SCAN_RESULTS = ["VALID", "ALREADY_USED", "INVALID", "WRONG_EVENT"];
/** Why a scan was INVALID or WRONG_EVENT (null for VALID / ALREADY_USED). */
export const SCAN_REASONS = [
  "BAD_CODE", // not a ticket code, or the signature does not match (forged or edited)
  "UNKNOWN_TICKET", // genuine signature, but no such ticket
  "CANCELLED", // the ticket was refunded or cancelled
  "OTHER_EVENT", // a real ticket, for a different event
  "NOT_ASSIGNED", // the staff member is not on this event's staff list
];
/** The QR text is sent as-is: decoding, signature check and the decision all happen on the server. */
export const scanSchema = z.object({
  eventId: objectId,
  payload: z.string().trim().min(1).max(200),
});
export const scanHistoryQuerySchema = z.object({
  eventId: objectId.optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

// ---- Analytics (Phase 8) ----

/** Sales are grouped into calendar days in this time zone (the platform sells in INR, to India). */
export const ANALYTICS_TIMEZONE = "Asia/Kolkata";

// ---- Admin pages and organizer applications (Phase 8) ----

export const APPLICATION_STATUSES = ["PENDING", "APPROVED", "REJECTED"];
export const applicationCreateSchema = z.object({
  organization: z.string().trim().min(2).max(120),
  message: z.string().trim().min(10, "Tell us a little more (at least 10 characters)").max(2000),
});

const page = {
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
};
const search = z.string().trim().max(120).optional();
export const adminUsersQuerySchema = z.object({
  ...page,
  q: search,
  role: z.enum(ROLES).optional(),
});
export const adminApplicationsQuerySchema = z.object({
  ...page,
  q: search,
  status: z.enum(APPLICATION_STATUSES).optional(),
});
/** Upgrade U2 (D10): the read-only admin Events list. No status: every status. */
export const adminEventsQuerySchema = z.object({
  ...page,
  status: z.enum(EVENT_STATUSES).optional(),
});
export const adminOrdersQuerySchema = z.object({
  ...page,
  /** An order id, a Razorpay order_/pay_ id, or a buyer's email. */
  q: search,
  status: z.enum(ORDER_STATUSES).optional(),
  refundStatus: z.enum(REFUND_STATUSES).optional(),
  eventId: objectId.optional(),
});
export const adminAuditQuerySchema = z.object({
  ...page,
  action: z.enum(AUDIT_ACTIONS).optional(),
  actorId: objectId.optional(),
  targetType: z.enum(AUDIT_TARGETS).optional(),
  targetId: objectId.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export const roleChangeSchema = z.object({ role: z.enum(ROLES), reason: reasonSchema });
export const adminActionSchema = z.object({ reason: reasonSchema });
/** Retry a failed refund: the order's own (no paymentId), or one of its extra payments' refunds. */
export const adminRefundRetrySchema = z.object({
  reason: reasonSchema,
  paymentId: z
    .string()
    .regex(/^pay_[A-Za-z0-9]{1,40}$/)
    .optional(),
});
