import express from "express";

/**
 * The client's IP for a raw Node request (a Socket.io handshake), worked out exactly as Express's
 * `req.ip` does for HTTP routes: X-Forwarded-For counts only when TRUST_PROXY says a proxy is in
 * front, so a client cannot invent addresses to escape a per-IP limit. Uses Express's own logic
 * (a request object on an app with the same "trust proxy" setting) rather than a copy of it.
 * @param {boolean | number | string} trustProxy env.TRUST_PROXY
 * @returns {(req: import("node:http").IncomingMessage) => string}
 */
export function createClientIp(trustProxy) {
  const app = express();
  app.set("trust proxy", trustProxy);
  return (req) =>
    Object.create(app.request, {
      headers: { value: req.headers },
      socket: { value: req.socket },
      connection: { value: req.socket },
    }).ip ?? "unknown";
}
