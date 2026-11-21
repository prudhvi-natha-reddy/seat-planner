import { Server } from "socket.io";
import { parse as parseCookies } from "cookie";
import { seatEvents } from "../../lib/seatEvents.js";
import { createRateLimiter } from "../../lib/rateLimiter.js";
import { logger } from "../../lib/logger.js";
import { readAccessToken, verifyAccessToken } from "../../middleware/auth.js";
import { eventsService } from "../events/events.service.js";
import { loadSeatStatuses } from "../seats/seats.service.js";
import { createSeatBatcher } from "./batcher.js";

/** Everyone looking at one event's seat map. Joined on request, after a visibility check. */
export const eventRoom = (eventId) => `event:${eventId}`;
/** One user's private channel. Joined by the server from the verified token, never on request. */
export const userRoom = (userId) => `user:${userId}`;

/** Clients only ever send tiny messages ({ eventId }); Socket.io's default allows 1 MB each. */
const MAX_MESSAGE_BYTES = 4096;

/**
 * Real-time layer: forwards the in-process seat bus to Socket.io rooms.
 *
 * Protocol (PROJECT_SPEC.md, "WebSocket")
 *   client -> server  "event:join"  ({ eventId }, ack)
 *                       ack({ ok: true, statuses: { [seatId]: "held" | "sold" } } | { ok: false, code })
 *                       statuses lists only unavailable seats; every other seat is available.
 *                     "event:leave" ({ eventId })
 *   server -> client  "seats:update" { eventId, changes: [{ seatId, status }] }   (event room)
 *                     "hold:expired" { orderId }                                  (private room)
 *                     "order:updated" { orderId, status }                         (private room)
 *                     "auth:expired"   the cookie's access token had expired; refresh and reconnect
 *
 * Single instance for now: rooms live in this process's memory. Several instances need the Redis
 * adapter (Phase 10), which makes io.to(room).emit() reach sockets on every instance; nothing else
 * here changes.
 *
 * @param {import("node:http").Server} httpServer
 * @param {{ env: object, bus?: import("node:events").EventEmitter }} deps
 */
export function attachRealtime(httpServer, { env, bus = seatEvents }) {
  const allowedOrigins = env.CORS_ORIGIN.split(",").map((o) => o.trim());

  const io = new Server(httpServer, {
    serveClient: false,
    maxHttpBufferSize: MAX_MESSAGE_BYTES,
    cors: { origin: allowedOrigins, credentials: true },
    /**
     * Cross-site WebSocket hijacking guard. CORS does not apply to WebSockets: any website could open
     * a socket to us and the browser would attach the visitor's cookies. Browsers always send Origin on
     * WebSocket upgrades and cross-origin requests, so checking it here stops that. A missing Origin
     * means a non-browser client (script, test), which has no victim's cookies to borrow.
     */
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      callback(null, !origin || allowedOrigins.includes(origin));
    },
  });

  // Identity is decided once, at the handshake, from the same token HTTP routes use.
  io.use((socket, next) => {
    const { headers } = socket.request;
    const token = readAccessToken(parseCookies(headers.cookie ?? ""), headers.authorization);
    socket.data.user = null;
    if (token) {
      try {
        socket.data.user = verifyAccessToken(token, env.JWT_ACCESS_SECRET);
      } catch {
        // Expired or bad token: still connect (public seat maps need no login), but tell the client
        // so it can refresh its session and reconnect as itself.
        socket.data.authExpired = true;
      }
    }
    next();
  });

  // Each join reads the event from the database, so a socket may not spam them.
  const joinLimiter = createRateLimiter({ windowMs: 60_000, max: env.RATE_LIMIT_SOCKET_JOINS });

  io.on("connection", (socket) => {
    const { user } = socket.data;
    if (user) socket.join(userRoom(user.id));
    if (socket.data.authExpired) socket.emit("auth:expired");

    /**
     * The one event this socket asked to watch (joined, or still being checked). One at a time, so a
     * single socket cannot make the server track thousands of rooms.
     */
    let requested = null;
    /** Bumped by every join and leave: a slow, older join that finishes late must not take effect. */
    let joinSeq = 0;
    const stopWatching = () => {
      joinSeq++;
      if (requested) socket.leave(eventRoom(requested));
      requested = null;
    };

    socket.on("event:join", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const eventId = payload?.eventId;
      if (typeof eventId !== "string" || eventId.length > 64) {
        return reply({ ok: false, code: "NOT_FOUND" });
      }
      if (!joinLimiter.hit(socket.id).allowed) return reply({ ok: false, code: "RATE_LIMITED" });

      // Asking for an event means "stop showing me the old one", even if this join fails.
      stopWatching();
      requested = eventId;
      const ticket = joinSeq;
      const stale = () => ticket !== joinSeq || socket.disconnected;
      try {
        // Same rule as GET /events/:id/seats: published, or the caller owns it. Throws 404 otherwise.
        await eventsService.getVisibleEvent(eventId, user);
        if (stale()) return reply({ ok: false, code: "SUPERSEDED" });

        // Subscribe FIRST, then read: a change committed after the read is broadcast to a room we are
        // already in, and one committed before it is in the read. Nothing can fall in between. (Read
        // first and a hold landing in that gap would be missed until the next reconnect.)
        socket.join(eventRoom(eventId));
        const statuses = Object.fromEntries(await loadSeatStatuses(eventId));
        if (stale()) return reply({ ok: false, code: "SUPERSEDED" });
        reply({ ok: true, statuses });
      } catch (err) {
        if (ticket === joinSeq) stopWatching();
        if (err.status === 404) return reply({ ok: false, code: "NOT_FOUND" });
        logger.error({ err, eventId }, "socket join failed");
        reply({ ok: false, code: "INTERNAL" });
      }
    });

    socket.on("event:leave", (payload) => {
      // Messages on one socket arrive in order, so a leave naming an older event is out of date
      // (a newer join already replaced it) and must not drop the newer room.
      if (requested && payload?.eventId === requested) stopWatching();
    });
    // Rooms are left automatically on disconnect, and Socket.io deletes a room when it empties.
  });

  const batcher = createSeatBatcher({
    intervalMs: env.REALTIME_BATCH_MS,
    send: (eventId, changes) =>
      io.to(eventRoom(eventId)).emit("seats:update", { eventId, changes }),
  });
  const onSeats = ({ eventId, changes }) => batcher.add(eventId, changes);
  // Private and rare (one per expired order), so sent immediately rather than batched.
  const onExpired = ({ userId, orderId }) =>
    io.to(userRoom(userId)).emit("hold:expired", { orderId });
  // A webhook can settle an order while its page is open: tell that buyer's tabs to refetch it.
  const onOrder = ({ userId, orderId, status }) =>
    io.to(userRoom(userId)).emit("order:updated", { orderId, status });
  bus.on("seats:update", onSeats);
  bus.on("hold:expired", onExpired);
  bus.on("order:updated", onOrder);

  return {
    io,
    /** Test hook: send pending batches immediately. */
    flush: () => batcher.flushNow(),
    /**
     * Stops listening to the bus, drops pending batches, disconnects every socket, then closes the
     * HTTP server (waiting for in-flight requests). Open WebSockets would otherwise keep
     * server.close() from ever finishing.
     */
    async close() {
      bus.off("seats:update", onSeats);
      bus.off("hold:expired", onExpired);
      bus.off("order:updated", onOrder);
      batcher.close();
      await io.close();
    },
  };
}
