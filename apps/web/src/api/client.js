/**
 * Thin fetch wrapper. Three jobs:
 *  1. always send cookies (the session lives in httpOnly cookies);
 *  2. copy the readable csrf_token cookie into the X-CSRF-Token header (double-submit CSRF);
 *  3. on 401, try one silent /auth/refresh and replay the request once (same headers, so a hold's
 *     Idempotency-Key is reused and the replay cannot create a second order).
 */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.body = body;
  }
}

const readCookie = (name) =>
  document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);

async function raw(method, path, body, extraHeaders) {
  const headers = { Accept: "application/json", ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-CSRF-Token"] = readCookie("csrf_token") ?? "";
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: "include",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  return { res, json };
}

let refreshing = null;
/** Deduplicated: parallel 401s share one refresh call so the rotating token is used once. */
function refreshOnce() {
  refreshing ??= raw("POST", "/auth/refresh").finally(() => (refreshing = null));
  return refreshing;
}

export async function api(method, path, body, headers = {}) {
  let { res, json } = await raw(method, path, body, headers);
  if (res.status === 401 && !path.startsWith("/auth/")) {
    const r = await refreshOnce();
    if (r.res.ok) ({ res, json } = await raw(method, path, body, headers));
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

export const get = (path) => api("GET", path);
export const post = (path, body, headers) => api("POST", path, body, headers);
export const del = (path) => api("DELETE", path);
