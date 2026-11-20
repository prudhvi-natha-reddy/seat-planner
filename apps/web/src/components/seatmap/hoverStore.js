import { create } from "zustand";

/**
 * Which seat the tooltip describes. A tiny separate store so hovering re-renders ONLY the tooltip,
 * never the 2,000-seat map (the map writes here without subscribing).
 */
export const useHoverSeat = create(() => ({ seatId: null }));

export function setHoverSeat(seatId) {
  if (useHoverSeat.getState().seatId !== seatId) useHoverSeat.setState({ seatId });
}
