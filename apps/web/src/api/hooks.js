import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { get, post, del, ApiError, hasSession } from "./client.js";
import { reconnectSocket } from "./socket.js";
import { resetForAccount } from "./cache.js";
import { clockOffset, remainingMs } from "../lib/clock.js";
import { createSeatJournal, toSeatState } from "../lib/liveSeats.js";
import { isActive } from "../lib/orderStatus.js";

export const keys = {
  me: ["me"],
  events: (q, page) => ["events", { q, page }],
  event: (id) => ["event", id],
  seats: (id) => ["seats", id],
  order: (id) => ["order", id],
  myTickets: ["myTickets"],
};

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      if (!hasSession()) return null; // no session cookie: logged out, no need to ask the server
      try {
        return (await get("/me")).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null; // logged out is not an error
        throw e;
      }
    },
    staleTime: 5 * 60_000,
  });
}

export function useAuthMutation(path) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => post(path, body),
    onSuccess: (data) => {
      // A different account (or none): drop the previous account's cached data (audit L4).
      resetForAccount(qc, keys.me, data?.user ?? null);
      // Login and sign-up answer with the account only; /me adds what the pages need on top (how
      // many events the account can work the gate for), so read it once more.
      if (data?.user) qc.invalidateQueries({ queryKey: keys.me });
      reconnectSocket(); // the socket learns who we are only at its handshake
    },
  });
}

export const useEvents = (q, page) =>
  useQuery({
    queryKey: keys.events(q, page),
    queryFn: () => get(`/events?q=${encodeURIComponent(q)}&page=${page}`),
    // Keep showing the previous results while a new search loads (no skeleton flash while typing).
    placeholderData: (previous) => previous,
  });

export const useEvent = (id) =>
  useQuery({ queryKey: keys.event(id), queryFn: () => get(`/events/${id}`), enabled: !!id });

/** Live updates that arrive while a seats request is in flight (see lib/liveSeats.js). */
export const seatJournal = createSeatJournal();

async function fetchSeats(id) {
  const mark = seatJournal.begin(id);
  try {
    return seatJournal.replay(id, mark, toSeatState(await get(`/events/${id}/seats`)));
  } finally {
    seatJournal.end(id);
  }
}

/** { eventId, seats: layout (no status), status: Map<seatId, status> }. Kept live by useLiveSeats. */
export const useSeats = (id) =>
  useQuery({ queryKey: keys.seats(id), queryFn: () => fetchSeats(id), enabled: !!id });

/** Fetches an order and measures the browser-vs-server clock offset for the countdown. */
async function fetchOrderWithClock(id) {
  const sentAt = Date.now();
  const data = await get(`/orders/${id}`);
  return { ...data, clockOffsetMs: clockOffset(data.serverNow, sentAt, Date.now()) };
}

/** While an active order's time is up but the server has not marked it EXPIRED yet, poll every 2 s. */
const pollWhileExpiring = (query) => {
  const d = query.state.data;
  return d && isActive(d.order.status) && remainingMs(d.order.holdExpiresAt, d.clockOffsetMs) === 0
    ? 2000
    : false;
};

export const useOrder = (id) =>
  useQuery({
    queryKey: keys.order(id),
    queryFn: () => fetchOrderWithClock(id),
    refetchInterval: pollWhileExpiring,
  });

export function useCreateHold(eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ seatIds, idempotencyKey }) =>
      post(`/events/${eventId}/holds`, { seatIds }, { "Idempotency-Key": idempotencyKey }),
    // Whatever happened, the seat snapshot may have changed.
    onSettled: () => qc.invalidateQueries({ queryKey: keys.seats(eventId) }),
  });
}

export function useReleaseHold(orderId, eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => del(`/orders/${orderId}/hold`),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: keys.order(orderId) });
      if (eventId) qc.invalidateQueries({ queryKey: keys.seats(eventId) });
    },
  });
}

export const useMyTickets = () =>
  useQuery({ queryKey: keys.myTickets, queryFn: async () => (await get("/me/tickets")).tickets });
