import { z } from "zod";

/** "true"/"false" -> boolean, digits -> hop count, anything else -> Express trust-proxy string. */
const trustProxy = z
  .string()
  .default("false")
  .transform((v) =>
    v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v,
  );

const perMinute = (def) => z.coerce.number().int().min(1).default(def);

const RAZORPAY_HELP =
  "Razorpay is required. Create test keys in the Razorpay Dashboard (Test Mode) -> Account & " +
  "Settings -> API Keys, and put them in .env (see .env.example).";
/** A required secret with a message that says how to fix it, instead of zod's bare "Required". */
const secret = (name, min, help) =>
  z
    .string({ required_error: `${name} is missing. ${help}` })
    .min(min, `${name} must be at least ${min} characters. ${help}`);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().default(4000),
    MONGO_URI: z.string().min(1),
    /** Optional until the Redis phase; when unset, /readyz does not check Redis. */
    REDIS_URL: z.string().min(1).optional(),
    JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters"),
    ACCESS_TOKEN_TTL_MIN: z.coerce.number().default(15),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(7),
    CORS_ORIGIN: z.string().default("http://localhost:5173"),
    /** Only trust X-Forwarded-For when a known proxy is in front; otherwise clients could spoof their IP. */
    TRUST_PROXY: trustProxy,
    HOLD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(250).default(5000),
    RATE_LIMIT_AUTH_PER_IP: perMinute(20),
    RATE_LIMIT_LOGIN_PER_EMAIL: perMinute(10),
    RATE_LIMIT_HOLDS_PER_USER: perMinute(20),
    RATE_LIMIT_HOLDS_PER_IP: perMinute(300),
    /** Seat changes are collected for this long, then sent to viewers as one message per event. */
    REALTIME_BATCH_MS: z.coerce.number().int().min(10).max(1000).default(100),
    /** Room joins per socket per minute (each join reads the event from the database). */
    RATE_LIMIT_SOCKET_JOINS: perMinute(30),
    /** Simultaneous live-update connections from one IP (each holds memory and a file descriptor). */
    SOCKET_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).default(50),
    /** Signed-in connections per account (all its tabs and devices), counted apart from the IP cap. */
    SOCKET_MAX_CONNECTIONS_PER_ACCOUNT: z.coerce.number().int().min(1).default(20),
    /** Every connection from one IP, signed in or not: the ceiling for a large shared network. */
    SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL: z.coerce.number().int().min(1).default(1000),
    /**
     * FAILED session refreshes per IP per minute (no, unknown or replayed token). Successful ones
     * do not count, so users behind one shared IP do not share it.
     */
    RATE_LIMIT_REFRESH_PER_IP: perMinute(60),
    /** Refreshes per session per minute (a tab refreshes once per ACCESS_TOKEN_TTL_MIN). */
    RATE_LIMIT_REFRESH_PER_SESSION: perMinute(10),
    /** Refreshes per account per minute, all of its sessions (devices) together. */
    RATE_LIMIT_REFRESH_PER_ACCOUNT: perMinute(30),

    // ---- Payments: Razorpay is the only provider, so its credentials are required ----
    RAZORPAY_KEY_ID: z
      .string({ required_error: `RAZORPAY_KEY_ID is missing. ${RAZORPAY_HELP}` })
      .regex(/^rzp_(test|live)_[A-Za-z0-9]+$/, `RAZORPAY_KEY_ID must look like rzp_test_...`),
    RAZORPAY_KEY_SECRET: secret("RAZORPAY_KEY_SECRET", 8, RAZORPAY_HELP),
    /** Chosen by you; type the same value into Dashboard -> Webhooks. Signs every webhook body. */
    RAZORPAY_WEBHOOK_SECRET: secret(
      "RAZORPAY_WEBHOOK_SECRET",
      12,
      "Generate one (see .env.example) and use the same value when adding the webhook in Razorpay.",
    ),
    /** How long a buyer may take on Razorpay's checkout once it is opened (extends the hold once). */
    PAYMENT_WINDOW_SECONDS: z.coerce.number().int().min(60).max(1800).default(600),
    RATE_LIMIT_CHECKOUT_PER_USER: perMinute(10),
    RATE_LIMIT_SCANS_PER_STAFF: perMinute(120),
    /**
     * Razorpay webhook deliveries per source IP per minute. Generous: a busy sale sends several events
     * per payment, plus retries. A limited delivery gets 429 and Razorpay retries it later.
     */
    RATE_LIMIT_WEBHOOK_PER_IP: perMinute(600),

    // ---- Tickets and email ----
    /** Signs QR payloads. Changing it invalidates every QR code already issued. */
    TICKET_QR_SECRET: secret(
      "TICKET_QR_SECRET",
      32,
      "Generate one with the command in .env.example.",
    ),
    /** file: each email is written to MAIL_DIR as an .eml file (dev). smtp: sent through SMTP_URL. */
    MAIL_TRANSPORT: z.enum(["file", "smtp"]).default("file"),
    MAIL_DIR: z.string().min(1).default("tmp/mail"),
    // "" counts as unset: Compose passes ${SMTP_URL:-} as an empty string.
    SMTP_URL: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),
    MAIL_FROM: z.string().min(3).default("Seat Planner <tickets@seat-planner.local>"),
    /** Links in emails point here. */
    WEB_URL: z.string().url().default("http://localhost:5173"),
    /** How often old webhook summaries are purged (retention: lib/retention.js). */
    RETENTION_INTERVAL_MS: z.coerce.number().int().min(1000).default(3_600_000),
    /** How often the outbox worker looks for refunds and emails to send. */
    OUTBOX_INTERVAL_MS: z.coerce.number().int().min(250).default(2000),
  })
  .superRefine((env, ctx) => {
    // Development and tests must never be able to charge a real card.
    if (env.NODE_ENV !== "production" && env.RAZORPAY_KEY_ID.startsWith("rzp_live_")) {
      ctx.addIssue({
        code: "custom",
        path: ["RAZORPAY_KEY_ID"],
        message: "Live Razorpay keys are refused outside NODE_ENV=production. Use rzp_test_ keys.",
      });
    }
    if (env.MAIL_TRANSPORT === "smtp" && !env.SMTP_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_URL"],
        message: "SMTP_URL is required when MAIL_TRANSPORT=smtp.",
      });
    }
  });

/** Thrown at startup with one readable line per problem. */
export class ConfigError extends Error {}

/** For one-off database scripts (seed, create-user), which need nothing but the database. */
export function loadMongoUri(source = process.env) {
  if (!source.MONGO_URI) throw new ConfigError("MONGO_URI is missing (see .env.example).");
  return source.MONGO_URI;
}

/** Validate config once at startup so a missing variable fails fast, not at first use. */
export function loadEnv(source = process.env) {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
  throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}`);
}

/** For entry points: a config problem prints its readable message and exits, no stack trace. */
export function loadEnvOrExit(source = process.env) {
  try {
    return loadEnv(source);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}
