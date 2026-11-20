import { create } from "zustand";
import { MAX_SEATS_PER_ORDER } from "@ticketing/shared";

/**
 * Selected seats for the event being viewed. Kept out of React Query because it is client-only state
 * (the server does not know about a selection until the hold request).
 */
export const useSelection = create((set, get) => ({
  eventId: null,
  selected: new Set(),
  /** seatIds taken from under the user (a 409, or a live update), for highlighting and the notice. */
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

  /**
   * Keeps the selection in line with live seat statuses:
   *  - someone else held or bought a seat this user had selected: drop it and flag it, so the user is
   *    told instead of the seat silently vanishing;
   *  - a flagged seat is back on sale (its holder released it): un-flag it so it can be picked again.
   * Seats whose status is unknown (`statusOf` returns undefined) are left alone.
   * @returns {string[]} the seats that were dropped
   */
  pruneUnavailable: (statusOf) => {
    const s = get();
    const taken = [...s.selected].filter((id) => {
      const status = statusOf(id);
      return status !== undefined && status !== "available";
    });
    const backOnSale = [...s.rejected].filter((id) => statusOf(id) === "available");
    if (taken.length || backOnSale.length) {
      const selected = new Set(s.selected);
      taken.forEach((id) => selected.delete(id));
      const rejected = new Set([...s.rejected, ...taken]);
      backOnSale.forEach((id) => rejected.delete(id));
      set({ selected, rejected });
    }
    return taken;
  },

  clear: () => set({ selected: new Set(), rejected: new Set() }),
}));
