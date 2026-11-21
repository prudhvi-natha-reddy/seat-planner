import { ZodError } from "zod";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";

/** body-parser error types (express.json / express.raw) and what the client is told. */
const BODY_ERRORS = {
  "entity.parse.failed": { code: "INVALID_JSON", message: "The request body is not valid JSON" },
  "entity.too.large": { code: "PAYLOAD_TOO_LARGE", message: "The request body is too large" },
  "encoding.unsupported": { code: "BAD_REQUEST", message: "Unsupported content encoding" },
  "charset.unsupported": { code: "BAD_REQUEST", message: "Unsupported charset" },
  "request.aborted": { code: "BAD_REQUEST", message: "The request was aborted" },
  "request.size.invalid": { code: "BAD_REQUEST", message: "The request body is incomplete" },
};

export function notFound(_req, _res, next) {
  next(new AppError(404, "NOT_FOUND", "Route not found"));
}

// Express recognises error middleware by its 4 arguments, so `_next` must stay.
export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: "VALIDATION_ERROR", message: "Invalid input", details: err.flatten() },
    });
  }
  if (err instanceof AppError) {
    // Thrown rate limits (not only the rateLimit middleware) tell the client when to come back.
    if (err.status === 429 && err.details?.retryAfterSeconds) {
      res.set("Retry-After", String(err.details.retryAfterSeconds));
    }
    return res
      .status(err.status)
      .json({ error: { code: err.code, message: err.message, ...(err.details ?? {}) } });
  }
  // The body parsers' own errors (malformed JSON, too large, bad encoding) are the client's fault: a
  // 4xx with a fixed message, not a logged 500. Their messages (parser internals) are not echoed.
  const bodyError = BODY_ERRORS[err?.type];
  if (bodyError && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: bodyError });
  }
  logger.error({ err }, "unhandled error");
  // Never leak internals to the client.
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
}
