import { ZodError } from "zod";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";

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
    return res
      .status(err.status)
      .json({ error: { code: err.code, message: err.message, ...(err.details ?? {}) } });
  }
  logger.error({ err }, "unhandled error");
  // Never leak internals to the client.
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
}
