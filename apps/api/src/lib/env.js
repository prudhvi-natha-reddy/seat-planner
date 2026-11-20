import { z } from "zod";

/** "true"/"false" -> boolean, digits -> hop count, anything else -> Express trust-proxy string. */
const trustProxy = z
  .string()
  .default("false")
  .transform((v) =>
    v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v,
  );

const perMinute = (def) => z.coerce.number().int().min(1).default(def);

const schema = z.object({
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
});

/** Validate config once at startup so a missing variable fails fast, not at first use. */
export function loadEnv(source = process.env) {
  return schema.parse(source);
}
