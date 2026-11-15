import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { get, post, ApiError } from "./client.js";

export const keys = {
  me: ["me"],
  events: (q, page) => ["events", { q, page }],
  event: (id) => ["event", id],
  seats: (id) => ["seats", id],
  order: (id) => ["order", id],
};

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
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
    onSuccess: (data) => qc.setQueryData(keys.me, data?.user ?? null),
  });
}

export const useEvents = (q, page) =>
  useQuery({
    queryKey: keys.events(q, page),
    queryFn: () => get(`/events?q=${encodeURIComponent(q)}&page=${page}`),
  });

export const useEvent = (id) =>
  useQuery({ queryKey: keys.event(id), queryFn: () => get(`/events/${id}`) });

export const useSeats = (id) =>
  useQuery({ queryKey: keys.seats(id), queryFn: () => get(`/events/${id}/seats`) });

export const useOrder = (id) =>
  useQuery({ queryKey: keys.order(id), queryFn: () => get(`/orders/${id}`) });

export function useCreateHold(eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (seatIds) => post(`/events/${eventId}/holds`, { seatIds }),
    // Whatever happened, the seat snapshot may have changed.
    onSettled: () => qc.invalidateQueries({ queryKey: keys.seats(eventId) }),
  });
}
