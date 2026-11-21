// The order page is always its own document, so it carries the policy that allows Razorpay's inline
// styles (and no other page does).
import { describe, it, expect } from "vitest";
import { documentPath, needsCheckoutDocument, openOrderPage } from "../src/lib/checkoutDocument.js";

const fakeWindow = (loadedAt, current = loadedAt) => {
  const assigned = [];
  return {
    performance: { getEntriesByType: () => [{ name: `http://localhost${loadedAt}` }] },
    location: { href: `http://localhost${current}`, assign: (url) => assigned.push(url) },
    assigned,
  };
};

describe("checkout document", () => {
  it("the document path is where the page was loaded, not where routing took it", () => {
    expect(documentPath(fakeWindow("/events/abc", "/orders/xyz"))).toBe("/events/abc");
    // No navigation entry (old browsers): the current location.
    expect(documentPath({ location: { href: "http://localhost/orders/x" } })).toBe("/orders/x");
  });

  it("an order page reached without its own page load must reload", () => {
    expect(needsCheckoutDocument("/events/abc", "/orders/xyz")).toBe(true);
    expect(needsCheckoutDocument("/orders/xyz", "/orders/xyz")).toBe(false);
    expect(needsCheckoutDocument("/orders/old", "/orders/new")).toBe(false); // already allowed
    expect(needsCheckoutDocument("/orders/xyz", "/tickets")).toBe(false);
    expect(needsCheckoutDocument("/", "/admin/orders/xyz")).toBe(false);
  });

  it("opening an order page is a full page load", () => {
    const win = fakeWindow("/events/abc");
    openOrderPage("64b000000000000000000001", win);
    expect(win.assigned).toEqual(["/orders/64b000000000000000000001"]);
  });
});
