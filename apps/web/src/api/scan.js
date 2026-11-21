import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, post } from "./client.js";

export const scanKeys = { history: (eventId) => ["my-scans", eventId] };

/** POST /scan with the raw QR text: the server validates everything. */
export function useScan(eventId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload) => post("/scan", { eventId, payload }),
    onSettled: () => qc.invalidateQueries({ queryKey: scanKeys.history(eventId) }),
  });
}

export const useScanHistory = (eventId) =>
  useQuery({
    queryKey: scanKeys.history(eventId),
    queryFn: () => get(`/me/scans?eventId=${eventId}&limit=10`),
  });
