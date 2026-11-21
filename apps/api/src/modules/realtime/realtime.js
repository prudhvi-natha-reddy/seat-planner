import { Server } from "socket.io";
import { parse as parseCookies } from "cookie";
import { seatEvents } from "../../lib/seatEvents.js";
import { createRateLimiter } from "../../lib/rateLimiter.js";
import { logger } from "../../lib/logger.js";
import { readAccessToken, verifyAccessToken } from "../../middleware/auth.js";
import { createClientIp } from "../../lib/clientIp.js";
import { liveSessionUser } from "../auth/auth.service.js";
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
 * Connections follow the session. The handshake checks the token AND the database: the session must
 * still be open, and the role is the account's current one. Logout, a role change or an ended session
 * closes every connection the user has (all tabs, all devices); the browser reconnects at once and
 * that handshake decides afresh (its own session if it still has one, anonymous otherwise).
 * At most SOCKET_MAX_CONNECTIONS_PER_IP connections are open per client IP.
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
  const clientIp = createClientIp(env.TRUST_PROXY);
  /**
   * Open connections, counted three ways (an entry is removed when its count drops to zero):
   *  - perIp: ANONYMOUS connections per client IP (SOCKET_MAX_CONNECTIONS_PER_IP);
   *  - perAccount: signed-in connections per account (SOCKET_MAX_CONNECTIONS_PER_ACCOUNT), so many
   *    people behind one shared IP (an office, a campus NAT) do not use up each other's places;
   *  - totalPerIp: everything from one IP (SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL), so accounts cannot
   *    be used to get around the per-IP cap without limit.
   * "Signed in" here means a valid access-token signature; whether the session is still open is
   * checked in the handshake below (it then connects anonymously, but keeps the account's place).
   */
  const perIp = new Map();
  const perAccount = new Map();
  const totalPerIp = new Map();
  const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const remove = (map, key) => {
    const left = map.get(key) - 1;
    if (left > 0) map.set(key, left);
    else map.delete(key);
  };
  /** Who a handshake request counts as: the account behind a valid token, or its IP. */
  const classify = (req) => {
    const token = readAccessToken(
      parseCookies(req.headers.cookie ?? ""),
      req.headers.authorization,
    );
    let account = null;
    try {
      account = token ? verifyAccessToken(token, env.JWT_ACCESS_SECRET).id : null;
    } catch {
      /* expired or invalid: counts as anonymous */
    }
    return { ip: clientIp(req), account };
  };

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
      if (origin && !allowedOrigins.includes(origin)) return callback("ORIGIN_NOT_ALLOWED", false);
      // Only a new connection's first request counts; later polls and the upgrade carry its `sid`.
      const isNew = !new URL(req.url, "http://x").searchParams.has("sid");
      if (isNew) {
        const { ip, account } = classify(req);
        const full =
          (totalPerIp.get(ip) ?? 0) >= env.SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL ||
          (account
            ? (perAccount.get(account) ?? 0) >= env.SOCKET_MAX_CONNECTIONS_PER_ACCOUNT
            : (perIp.get(ip) ?? 0) >= env.SOCKET_MAX_CONNECTIONS_PER_IP);
        if (full) return callback("TOO_MANY_CONNECTIONS", false);
      }
      callback(null, true);
    },
  });

  // Counted per transport connection (one per browser tab), released when it closes. The check above
  // and this count run in the same tick for a handshake, so simultaneous handshakes cannot overshoot.
  io.engine.on("connection", (conn) => {
    const { ip, account } = classify(conn.request);
    add(totalPerIp, ip);
    if (account) add(perAccount, account);
    else add(perIp, ip);
    conn.once("close", () => {
      remove(totalPerIp, ip);
      if (account) remove(perAccount, account);
      else remove(perIp, ip);
    });
  });

  /**
   * Handshakes still being checked, per user: how many, and a generation bumped by every revocation.
   * A logout that commits while a handshake is reading the database would otherwise be missed: the
   * revocation closes the sockets in the user's room, and this socket has not joined it yet. So the
   * connection handler compares generations and closes a socket whose check went stale. Entries live
   * only while a handshake is in flight.
   * @type {Map<string, { count: number, generation: number }>}
   */
  const inFlight = new Map();
  function beginCheck(userId) {
    const entry = inFlight.get(userId) ?? { count: 0, generation: 0 };
    entry.count += 1;
    inFlight.set(userId, entry);
    const started = entry.generation;
    let done = false;
    /** @returns {boolean} true if no revocation happened since the check began. Idempotent. */
    return () => {
      if (done) return false;
      done = true;
      const current = inFlight.get(userId);
      const fresh = current.generation === started;
      if (--current.count === 0) inFlight.delete(userId);
      return fresh;
    };
  }

  // Identity is decided at the handshake: the same token HTTP routes use, then the database (the
  // session must be open; the role is read fresh).
  io.use(async (socket, next) => {
    const { headers } = socket.request;
    const token = readAccessToken(parseCookies(headers.cookie ?? ""), headers.authorization);
    socket.data.user = null;
    if (!token) return next();
    let claims;
    try {
      claims = verifyAccessToken(token, env.JWT_ACCESS_SECRET);
    } catch {
      // Expired or bad token: still connect (public seat maps need no login), but tell the client
      // so it can refresh its session and reconnect as itself.
      socket.data.authExpired = true;
      return next();
    }
    const finish = beginCheck(claims.id);
    // The client may hang up while we read; the handler below never runs then, so release here.
    socket.conn.once("close", finish);
    try {
      socket.data.user = await liveSessionUser(claims);
    } catch (err) {
      logger.error({ err }, "socket session check failed");
    }
    if (!socket.data.user) {
      finish();
      socket.conn.off("close", finish);
      // Logged out, ended or unknown session: anonymous. A browser with a session refreshes.
      socket.data.authExpired = true;
      return next();
    }
    socket.data.finishCheck = () => {
      socket.conn.off("close", finish);
      return finish();
    };
    next();
  });

  // Each join reads the event from the database, so a socket may not spam them.
  const joinLimiter = createRateLimiter({ windowMs: 60_000, max: env.RATE_LIMIT_SOCKET_JOINS });

  io.on("connection", (socket) => {
    const { user } = socket.data;
    if (user) {
      socket.join(userRoom(user.id));
      // Revoked while its check was running: the decision is stale. The client reconnects and the
      // next handshake reads the committed state.
      if (!socket.data.finishCheck()) return socket.disconnect(true);
    }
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
    // The join budget is keyed by this socket's id, which no socket will ever have again: drop it now
    // instead of keeping it until the limiter's next prune (up to two minutes of churned sockets).
    socket.once("disconnect", () => joinLimiter.forget(socket.id));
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
  // Logout, role change, ended session: close every connection of that user, on every device, and
  // make any handshake of theirs that is still being checked fail its freshness test.
  const onRevoked = ({ userId }) => {
    const entry = inFlight.get(userId);
    if (entry) entry.generation += 1;
    io.in(userRoom(userId)).disconnectSockets(true);
  };
  bus.on("seats:update", onSeats);
  bus.on("hold:expired", onExpired);
  bus.on("order:updated", onOrder);
  bus.on("user:connections-revoked", onRevoked);

  return {
    io,
    /** Test hook: send pending batches immediately. */
    flush: () => batcher.flushNow(),
    /** Test hooks: open connections, anonymous per IP, signed-in per account, all per IP. */
    connectionsPerIp: () => new Map(perIp),
    connectionsPerAccount: () => new Map(perAccount),
    connectionsTotalPerIp: () => new Map(totalPerIp),
    /**
     * Test hook: everything this layer keeps per connection, so a test can check it all returns to
     * zero once clients leave.
     */
    stateSizes: () => ({
      engineClients: io.engine.clientsCount,
      sockets: io.of("/").sockets.size,
      rooms: io.of("/").adapter.rooms.size,
      ipEntries: perIp.size,
      accountEntries: perAccount.size,
      totalIpEntries: totalPerIp.size,
      handshakesInFlight: inFlight.size,
      joinBudgets: joinLimiter.size(),
      pendingBatches: batcher.size(),
    }),
    /**
     * Stops listening to the bus, drops pending batches, disconnects every socket, then closes the
     * HTTP server (waiting for in-flight requests). Open WebSockets would otherwise keep
     * server.close() from ever finishing.
     */
    async close() {
      bus.off("seats:update", onSeats);
      bus.off("hold:expired", onExpired);
      bus.off("order:updated", onOrder);
      bus.off("user:connections-revoked", onRevoked);
      batcher.close();
      await io.close();
    },
  };
}
