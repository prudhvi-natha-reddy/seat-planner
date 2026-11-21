import { io } from "socket.io-client";
import { hasSession, refreshSession } from "./client.js";

/**
 * One Socket.io connection per tab, shared by every page that needs live data, and open only while
 * one does: pages call acquireSocket() on mount and releaseSocket() on unmount. The socket
 * disconnects a few seconds after the last release, so browsing the home page holds no connection,
 * while moving between two live pages (event -> order) does not reconnect.
 *
 * Reconnecting after a dropped connection is Socket.io's job (exponential backoff with jitter, so a
 * restarted server is not hit by every client at the same instant). Catching up afterwards is the
 * pages' job: they rejoin on every "connect" (see live.js).
 */
const IDLE_DISCONNECT_MS = 5000;
/** At most one refresh attempt per minute, so a server that keeps saying "expired" cannot loop us. */
const REFRESH_COOLDOWN_MS = 60_000;
/**
 * The server closes a user's connections when their session changes (logout on any device, a role
 * change). Reconnect after a short random pause, so all tabs and devices do not arrive at once.
 */
export const SERVER_CLOSE_RECONNECT_MS = { min: 250, spread: 750 };

let socket = null;
let users = 0;
let idleTimer = 0;
let lastRefreshAt = -Infinity;

function create() {
  // Same origin: Vite proxies /socket.io in dev, the reverse proxy will in production. The browser
  // sends the session cookies with the handshake by itself.
  const s = io({ autoConnect: false });
  s.on("auth:expired", async () => {
    // The 15-minute access cookie ran out while the refresh cookie is still valid. Renew it, then
    // handshake again so the server knows who we are (private messages need that).
    if (!hasSession() || Date.now() - lastRefreshAt < REFRESH_COOLDOWN_MS) return;
    lastRefreshAt = Date.now();
    if (await refreshSession()) reconnectSocket();
  });
  // Socket.io reconnects by itself after a lost connection, but not after the server closed it on
  // purpose. Ours does that only when the session changed, so handshake again: the server then
  // decides who we are now (this session if it is still open, anonymous after a logout).
  s.on("disconnect", (reason) => {
    if (reason !== "io server disconnect") return;
    const { min, spread } = SERVER_CLOSE_RECONNECT_MS;
    setTimeout(
      () => {
        if (users > 0 && !s.active) s.connect();
      },
      min + Math.random() * spread,
    );
  });
  return s;
}

export function acquireSocket() {
  clearTimeout(idleTimer);
  users += 1;
  socket ??= create();
  if (!socket.active) socket.connect(); // `active`: connected, or trying to (re)connect
  return socket;
}

export function releaseSocket() {
  users = Math.max(0, users - 1);
  if (users === 0) idleTimer = setTimeout(() => socket?.disconnect(), IDLE_DISCONNECT_MS);
}

/** After login or logout: the server reads identity only at the handshake, so run it again. */
export function reconnectSocket() {
  if (!socket?.active) return; // not connected: the next acquireSocket() handshakes fresh anyway
  socket.disconnect();
  socket.connect();
}
