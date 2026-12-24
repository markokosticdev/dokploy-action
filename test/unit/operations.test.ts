import { describe, expect, it } from "vitest";
import { OPERATIONS } from "../../src/operations/names.js";
import { registeredOperations } from "../../src/operations/index.js";

describe("operations registry", () => {
  it("registers every documented v1 operation", () => {
    expect(registeredOperations()).toEqual(OPERATIONS);
    for (const required of [
      "compose-deploy",
      "application-deploy",
      "database-create",
      "domain-ensure",
      "ephemeral-cleanup",
      "api-call",
      "backup-run",
      "rollout-verify",
    ]) {
      expect(OPERATIONS).toContain(required);
    }
  });
});
