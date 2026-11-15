import { create } from "zustand";
import { MAX_SEATS_PER_ORDER } from "@ticketing/shared";

/**
 * Selected seats for the event being viewed. Kept out of React Query because it is client-only state
 * (the server does not know about a selection until the hold request).
 */
export const useSelection = create((set, get) => ({
  eventId: null,
  selected: new Set(),
  /** seatIds the server reported as taken on the last 409, for highlighting. */
  rejected: new Set(),

  /** Switching events clears everything. */
  setEvent: (eventId) =>
    set((s) => (s.eventId === eventId ? s : { eventId, selected: new Set(), rejected: new Set() })),

  toggle: (seatId) => {
    const next = new Set(get().selected);
    if (next.has(seatId)) next.delete(seatId);
    else if (next.size >= MAX_SEATS_PER_ORDER) return false;
    else next.add(seatId);
    set({ selected: next, rejected: new Set() });
    return true;
  },

  /** On 409: drop the taken seats, keep the rest, remember which were taken. */
  rejectSeats: (ids) =>
    set((s) => {
      const selected = new Set(s.selected);
      ids.forEach((id) => selected.delete(id));
      return { selected, rejected: new Set(ids) };
    }),

  /** Seats that became held/sold under the user (e.g. after a snapshot refetch) must drop out. */
  pruneUnavailable: (statusOf) =>
    set((s) => {
      const selected = new Set([...s.selected].filter((id) => statusOf(id) === "available"));
      return selected.size === s.selected.size ? s : { selected };
    }),

  clear: () => set({ selected: new Set(), rejected: new Set() }),
}));
