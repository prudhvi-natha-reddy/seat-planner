import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { api, ApiError } from "../src/api/client.js";

/** A scripted fetch: each call takes the next answer; records the paths it was asked for. */
function script(answers) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    const [status, body] = answers.shift();
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return calls;
}
const forbidden = [403, { error: { code: "FORBIDDEN", message: "You do not have access" } }];

beforeEach(() => {
  globalThis.document = { cookie: "csrf_token=abc" }; // a session exists
});
afterEach(() => {
  delete globalThis.document;
  delete globalThis.fetch;
});

describe("api client: a role changed since the token was issued", () => {
  it("a 403 FORBIDDEN refreshes the session once and replays the request", async () => {
    const calls = script([forbidden, [200, { user: {} }], [200, { events: [] }]]);
    expect(await api("GET", "/me/events")).toEqual({ events: [] });
    expect(calls).toEqual([
      "GET /api/v1/me/events",
      "POST /api/v1/auth/refresh",
      "GET /api/v1/me/events",
    ]);
  });

  it("a genuine 403 is still a 403 after the one refresh (no loop)", async () => {
    const calls = script([forbidden, [200, {}], forbidden]);
    await expect(api("GET", "/admin/stats")).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    expect(calls.filter((c) => c.includes("/auth/refresh"))).toHaveLength(1);
  });

  it("other 403s and errors are not retried", async () => {
    const calls = script([[403, { error: { code: "CSRF_INVALID", message: "x" } }]]);
    await expect(api("POST", "/events", {})).rejects.toBeInstanceOf(ApiError);
    expect(calls).toEqual(["POST /api/v1/events"]);
  });
});
