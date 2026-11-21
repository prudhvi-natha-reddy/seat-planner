import { describe, it, expect } from "vitest";
import { loadEnv, ConfigError } from "../src/lib/env.js";
import { RZP } from "./razorpayMock.js";

const base = {
  MONGO_URI: "mongodb://x",
  JWT_ACCESS_SECRET: "j".repeat(32),
  TICKET_QR_SECRET: "q".repeat(32),
  RAZORPAY_KEY_ID: RZP.keyId,
  RAZORPAY_KEY_SECRET: RZP.keySecret,
  RAZORPAY_WEBHOOK_SECRET: RZP.webhookSecret,
};
const without = (key) => Object.fromEntries(Object.entries(base).filter(([k]) => k !== key));
const errorFor = (source) => {
  try {
    loadEnv(source);
  } catch (err) {
    return err;
  }
  throw new Error("expected loadEnv to throw");
};

describe("configuration fails fast", () => {
  it("accepts a complete test configuration", () => {
    expect(loadEnv(base).RAZORPAY_KEY_ID).toBe(RZP.keyId);
  });

  it.each(["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"])(
    "refuses to start without %s, saying what to do",
    (key) => {
      const err = errorFor(without(key));
      expect(err).toBeInstanceOf(ConfigError);
      expect(err.message).toContain(`${key} is missing`);
    },
  );

  it("explains where Razorpay keys come from", () => {
    expect(errorFor(without("RAZORPAY_KEY_ID")).message).toMatch(/Razorpay is required.*API Keys/);
  });

  it("rejects a malformed key id", () => {
    expect(errorFor({ ...base, RAZORPAY_KEY_ID: "key_123" }).message).toContain("rzp_test_");
  });

  it("refuses live keys outside production, allows them in production", () => {
    const live = { ...base, RAZORPAY_KEY_ID: "rzp_live_abc123" };
    expect(errorFor({ ...live, NODE_ENV: "development" }).message).toMatch(/Live Razorpay keys/);
    expect(errorFor({ ...live, NODE_ENV: "test" }).message).toMatch(/Live Razorpay keys/);
    expect(loadEnv({ ...live, NODE_ENV: "production" }).RAZORPAY_KEY_ID).toBe("rzp_live_abc123");
  });

  it("needs a long QR secret, and SMTP_URL when mail goes over SMTP", () => {
    expect(errorFor({ ...base, TICKET_QR_SECRET: "short" }).message).toContain("TICKET_QR_SECRET");
    expect(errorFor({ ...base, MAIL_TRANSPORT: "smtp" }).message).toContain("SMTP_URL");
    expect(errorFor({ ...base, MAIL_TRANSPORT: "smtp", SMTP_URL: "" }).message).toContain(
      "SMTP_URL",
    );
    expect(loadEnv({ ...base, SMTP_URL: "" }).SMTP_URL).toBeUndefined(); // Compose's empty default
  });

  it("lists every problem at once", () => {
    const err = errorFor({ MONGO_URI: "mongodb://x", JWT_ACCESS_SECRET: "j".repeat(32) });
    for (const key of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "TICKET_QR_SECRET"]) {
      expect(err.message).toContain(key);
    }
  });
});
