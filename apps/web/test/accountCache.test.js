// Upgrade U2 (audit L4): logging in, signing up or logging out leaves nothing cached from the
// previous account. Uses TanStack Query's real QueryClient (no rendering needed).
import { describe, it, expect } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { resetForAccount } from "../src/api/cache.js";

const ME = ["me"];
const ada = { id: "a", name: "Ada", role: "user", gate: { events: 1 } };
const bob = { id: "b", name: "Bob", role: "organizer" };

/** A cache as Ada leaves it: her account, tickets, gates, application, plus public data. */
function adasCache() {
  const qc = new QueryClient();
  qc.setQueryData(ME, ada);
  qc.setQueryData(["myTickets"], [{ _id: "t1" }]);
  qc.setQueryData(["my-assignments"], { events: [{ _id: "e1" }] });
  qc.setQueryData(["my-organizer-application"], { application: { status: "PENDING" } });
  qc.setQueryData(["organizer-summary"], { totalEvents: 3 });
  qc.setQueryData(["admin", "events", {}], { items: [] });
  qc.setQueryData(["events", { q: "", page: 1 }], { items: [{ _id: "e1" }] });
  return qc;
}
const cachedKeys = (qc) =>
  qc
    .getQueryCache()
    .getAll()
    .map((q) => q.queryKey[0]);

describe("resetForAccount", () => {
  it("logging out: only /me is left, and it is null", () => {
    const qc = adasCache();
    resetForAccount(qc, ME, null);
    expect(cachedKeys(qc)).toEqual(["me"]);
    expect(qc.getQueryData(ME)).toBeNull();
  });

  it("another account logging in sees none of the previous account's data", () => {
    const qc = adasCache();
    resetForAccount(qc, ME, bob);
    expect(cachedKeys(qc)).toEqual(["me"]);
    expect(qc.getQueryData(ME)).toEqual(bob);
    for (const key of [["myTickets"], ["my-assignments"], ["my-organizer-application"]]) {
      expect(qc.getQueryData(key), key[0]).toBeUndefined();
    }
  });

  it("a component already reading /me sees the new account at once (the query is updated, not replaced)", () => {
    const qc = adasCache();
    const seen = [];
    const observer = new QueryObserver(qc, { queryKey: ME, enabled: false });
    const unsubscribe = observer.subscribe((result) => seen.push(result.data?.name ?? null));
    resetForAccount(qc, ME, bob);
    resetForAccount(qc, ME, null);
    unsubscribe();
    expect(seen).toEqual(["Bob", null]);
  });
});
