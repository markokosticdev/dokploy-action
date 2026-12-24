import { describe, expect, it } from "vitest";
import { isExpired, resolveExpiry } from "../../src/operations/ephemeral.js";
import { parseDescriptionMetadata } from "../../src/util/description.js";
import type { ComposeRecord } from "../../src/types.js";

describe("ephemeral expiry", () => {
  it("reads expiresAt from description metadata", () => {
    const compose: ComposeRecord = {
      composeId: "c1",
      name: "preview-42",
      appName: "preview-42-ab12cd",
      description: "kind=preview\nbranch=feature\nexpiresAt=2020-01-01T00:00:00.000Z",
    };
    expect(parseDescriptionMetadata(compose.description).kind).toBe("preview");
    expect(parseDescriptionMetadata(compose.description).branch).toBe("feature");
    expect(resolveExpiry(compose, "EPHEMERAL_EXPIRES_AT")).toBe(Date.parse("2020-01-01T00:00:00.000Z"));
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-01T00:00:00.000Z"))).toBe(true);
  });

  it("does not expire a stack just because createdAt plus TTL elapsed", () => {
    const compose: ComposeRecord = {
      composeId: "c1",
      name: "preview-42",
      appName: "preview-42",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-05T00:00:00.000Z"))).toBe(false);
  });

  it("honours EPHEMERAL_EXPIRES_AT when description expiry is absent", () => {
    const compose: ComposeRecord = {
      composeId: "c1",
      name: "preview-42",
      appName: "preview-42",
      env: "EPHEMERAL_EXPIRES_AT=2020-01-01T00:00:00.000Z",
    };
    expect(isExpired(compose, "EPHEMERAL_EXPIRES_AT", 72 * 3600_000, Date.parse("2026-01-01T00:00:00.000Z"))).toBe(true);
  });
});
