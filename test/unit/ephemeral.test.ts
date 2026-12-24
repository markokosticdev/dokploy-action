import { describe, expect, it } from "vitest";
import { isExpired } from "../../src/operations/ephemeral.js";
import type { ComposeRecord } from "../../src/types.js";

describe("ephemeral expiry", () => {
  it("honours EPHEMERAL_EXPIRES_AT", () => {
    const compose: ComposeRecord = {
      composeId: "c1",
      name: "preview-42",
      appName: "preview-42",
      env: "EPHEMERAL_EXPIRES_AT=2020-01-01T00:00:00.000Z",
    };
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-01T00:00:00.000Z"))).toBe(true);
  });

  it("falls back to createdAt plus TTL", () => {
    const compose: ComposeRecord = {
      composeId: "c1",
      name: "preview-42",
      appName: "preview-42",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-05T00:00:00.000Z"))).toBe(true);
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-02T00:00:00.000Z"))).toBe(false);
  });
});
