import { describe, it, expect } from "vitest";
import { signTicketPayload, verifyTicketPayload } from "../src/lib/hmac.js";

const SECRET = "s".repeat(40);
const ID = "665f1c2e9b1e8a0012345678";

describe("QR ticket payloads (HMAC-SHA256)", () => {
  it("round-trips: the payload names the ticket and verifies", () => {
    const payload = signTicketPayload(ID, SECRET);
    expect(payload.startsWith(`${ID}.`)).toBe(true);
    expect(verifyTicketPayload(payload, SECRET)).toBe(ID);
  });

  it("an edited ticket id breaks the signature", () => {
    const [, sig] = signTicketPayload(ID, SECRET).split(".");
    expect(verifyTicketPayload(`665f1c2e9b1e8a0012345679.${sig}`, SECRET)).toBeNull();
  });

  it("a payload signed with another secret, or a tampered signature, is refused", () => {
    expect(verifyTicketPayload(signTicketPayload(ID, "x".repeat(40)), SECRET)).toBeNull();
    const payload = signTicketPayload(ID, SECRET);
    const flipped = payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A");
    expect(verifyTicketPayload(flipped, SECRET)).toBeNull();
  });

  it("garbage is refused without throwing", () => {
    for (const bad of ["", "abc", `${ID}.`, `${ID}.short`, null, 42, "x".repeat(500)]) {
      expect(verifyTicketPayload(bad, SECRET)).toBeNull();
    }
  });
});
