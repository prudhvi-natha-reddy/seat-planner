import { describe, it, expect } from "vitest";
import { toQuery, describeAudit, pagerText, reasonError, ACTION_LABELS } from "../src/lib/admin.js";
import { AUDIT_ACTIONS } from "@ticketing/shared";

describe("admin helpers", () => {
  it("builds query strings without empty values", () => {
    expect(toQuery({ q: "a b", status: "", page: 2, role: undefined, x: null })).toBe(
      "?q=a+b&page=2",
    );
    expect(toQuery({ q: "  " })).toBe("");
  });

  it("names every audit action and describes each one from its details", () => {
    for (const action of AUDIT_ACTIONS) expect(ACTION_LABELS[action]).toBeTruthy();
    expect(
      describeAudit({
        action: "ROLE_CHANGED",
        details: { email: "a@b.c", from: "staff", to: "buyer", removedAssignments: 2 },
      }),
    ).toBe("a@b.c: staff → buyer (removed from 2 event staff lists)");
    expect(
      describeAudit({ action: "ORDER_REFUNDED", details: { tickets: 1, paymentId: "pay_X" } }),
    ).toBe("1 ticket cancelled, payment pay_X refunded");
    expect(
      describeAudit({
        action: "REFUND_RETRIED",
        details: { paymentId: "pay_X", previousError: "timeout" },
      }),
    ).toBe("Retried refund of pay_X (was: timeout)");
    expect(
      describeAudit({
        action: "REFUND_RETRIED",
        details: { paymentId: "pay_Y", previousError: null, extraPayment: true },
      }),
    ).toBe("Retried refund of extra payment pay_Y");
    expect(describeAudit({ action: "HOLD_RELEASED", details: { seats: 2 } })).toBe(
      "2 seats released",
    );
    expect(describeAudit({ action: "SOMETHING_NEW" })).toBe("SOMETHING_NEW"); // never crashes
  });

  it("pager text and the reason rule", () => {
    expect(pagerText({ page: 2, pages: 5, total: 93 })).toBe("Page 2 of 5 · 93 results");
    expect(pagerText({ page: 1, pages: 1, total: 1 })).toBe("Page 1 of 1 · 1 result");
    expect(reasonError("  ")).toMatch(/audit log/);
    expect(reasonError("ok")).toMatch(/audit log/);
    expect(reasonError("Asked by phone")).toBeNull();
  });
});
