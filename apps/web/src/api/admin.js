import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, patch, post } from "./client.js";
import { toQuery } from "../lib/admin.js";

const root = ["admin"];
export const adminKeys = {
  stats: [...root, "stats"],
  list: (kind, params) => [...root, kind, params],
  order: (id) => [...root, "order", id],
};

export const useAdminStats = () =>
  useQuery({ queryKey: adminKeys.stats, queryFn: () => get("/admin/stats") });

/** users | applications | orders | audit, with search/filters/page from the URL. */
export const useAdminList = (kind, params) =>
  useQuery({
    queryKey: adminKeys.list(kind, params),
    queryFn: () => get(`/admin/${kind}${toQuery(params)}`),
    placeholderData: (previous) => previous, // no skeleton flash when paging or filtering
  });

export const useAdminOrder = (id) =>
  useQuery({ queryKey: adminKeys.order(id), queryFn: () => get(`/admin/orders/${id}`) });

/** Every admin action changes several views (lists, stats, audit), so refresh all admin data. */
function useAdminMutation(fn) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: root }) });
}

export const useChangeRole = () =>
  useAdminMutation(({ userId, role, reason }) =>
    patch(`/admin/users/${userId}/role`, { role, reason }),
  );
export const useDecideApplication = () =>
  useAdminMutation(({ id, approve, reason }) =>
    post(`/admin/applications/${id}/${approve ? "approve" : "reject"}`, { reason }),
  );
/** `paymentId` (refund/retry only): retry an extra payment's refund instead of the order's own. */
export const useOrderAction = (orderId) =>
  useAdminMutation(({ action, reason, paymentId }) =>
    post(`/admin/orders/${orderId}/${action}`, { reason, ...(paymentId ? { paymentId } : {}) }),
  );

// ---- "Apply to organize" (buyers) ----
const myAppKey = ["my-organizer-application"];
export const useMyApplication = () =>
  useQuery({ queryKey: myAppKey, queryFn: () => get("/me/organizer-application") });
export function useApply() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => post("/me/organizer-application", body),
    onSuccess: (data) => qc.setQueryData(myAppKey, data),
  });
}
