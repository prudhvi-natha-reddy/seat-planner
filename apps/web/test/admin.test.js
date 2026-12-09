import { describe, it, expect } from "vitest";
import {
  toQuery,
  describeAudit,
  pagerText,
  reasonError,
  roleLabel,
  roleChangeWarning,
  ACTION_LABELS,
} from "../src/lib/admin.js";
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
        details: { email: "a@b.c", from: "user", to: "organizer", removedAssignments: 2 },
      }),
    ).toBe("a@b.c: user → organizer (removed from 2 event staff lists)");
    // A row written before the U1 role migration keeps its old role names; they are labelled.
    expect(
      describeAudit({
        action: "ROLE_CHANGED",
        details: { email: "a@b.c", from: "staff", to: "buyer", removedAssignments: 2 },
      }),
    ).toBe("a@b.c: staff (now user) → buyer (now user) (removed from 2 event staff lists)");
    expect(
      describeAudit({
        action: "APPLICATION_APPROVED",
        details: { organization: "Hall Co", from: "user", to: "organizer", removedAssignments: 1 },
      }),
    ).toBe("Hall Co: now an organizer (removed from 1 event staff list)");
    expect(
      describeAudit({ action: "APPLICATION_APPROVED", details: { organization: "Hall Co" } }),
    ).toBe("Hall Co: now an organizer");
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

describe("roles in the admin pages (Upgrade U1)", () => {
  it("labels legacy role names with the role they became", () => {
    expect(roleLabel("buyer")).toBe("buyer (now user)");
    expect(roleLabel("staff")).toBe("staff (now user)");
    for (const role of ["user", "organizer", "admin"]) expect(roleLabel(role)).toBe(role);
  });

  it("warns that leaving the user role removes gate access (D4), and about granting admin", () => {
    expect(roleChangeWarning("user", "organizer")).toMatch(/removed from every event's staff list/);
    expect(roleChangeWarning("organizer", "user")).toBeUndefined();
    const both = roleChangeWarning("user", "admin");
    expect(both).toMatch(/staff list/);
    expect(both).toMatch(/Admins can change anyone's role/);
    expect(roleChangeWarning("organizer", "admin")).not.toMatch(/staff list/);
  });
});
