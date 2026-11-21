// The shared socket reconnects after the server closes it (a session change: logout on any device,
// a role change), so the new handshake identifies it with the current session. Socket.io itself
// only reconnects after a lost connection.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fake = vi.hoisted(() => ({ socket: null }));
vi.mock("socket.io-client", () => ({
  io: () => {
    const handlers = new Map();
    fake.socket = {
      active: false,
      on: (name, fn) => handlers.set(name, fn),
      emitLocal: (name, ...args) => handlers.get(name)?.(...args),
      connect: vi.fn(function () {
        this.active = true;
      }),
      disconnect: vi.fn(function () {
        this.active = false;
      }),
    };
    return fake.socket;
  },
}));
vi.mock("../src/api/client.js", () => ({
  hasSession: () => true,
  refreshSession: async () => true,
}));

const { acquireSocket, releaseSocket, SERVER_CLOSE_RECONNECT_MS } =
  await import("../src/api/socket.js");
const maxDelay = SERVER_CLOSE_RECONNECT_MS.min + SERVER_CLOSE_RECONNECT_MS.spread;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** The server closed the connection on purpose. */
function serverCloses(socket) {
  socket.active = false;
  socket.emitLocal("disconnect", "io server disconnect");
}

describe("socket reconnects after the server closes it", () => {
  it("reconnects (after a short random pause) while a live page uses it", () => {
    const socket = acquireSocket();
    expect(socket.connect).toHaveBeenCalledTimes(1);
    serverCloses(socket);
    vi.advanceTimersByTime(SERVER_CLOSE_RECONNECT_MS.min - 1);
    expect(socket.connect).toHaveBeenCalledTimes(1); // not instantly: tabs spread out
    vi.advanceTimersByTime(maxDelay);
    expect(socket.connect).toHaveBeenCalledTimes(2);
    releaseSocket();
  });

  it("does not reconnect when no page needs it any more", () => {
    const socket = acquireSocket();
    const calls = socket.connect.mock.calls.length;
    releaseSocket();
    serverCloses(socket);
    vi.advanceTimersByTime(maxDelay + 10_000);
    expect(socket.connect).toHaveBeenCalledTimes(calls);
  });

  it("leaves other disconnects to Socket.io (lost connection) or to us (we closed it)", () => {
    const socket = acquireSocket();
    const calls = socket.connect.mock.calls.length;
    for (const reason of ["transport close", "io client disconnect", "ping timeout"]) {
      socket.emitLocal("disconnect", reason);
    }
    vi.advanceTimersByTime(maxDelay + 10);
    expect(socket.connect).toHaveBeenCalledTimes(calls);
    releaseSocket();
  });
});
