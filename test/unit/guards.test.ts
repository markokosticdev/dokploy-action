import { describe, expect, it } from "vitest";
import { assertDestructiveAllowed, assertNotProtected } from "../../src/guards/index.js";
import { actionInputs } from "./fixtures.js";

function inputs(overrides: Parameters<typeof actionInputs>[0] = {}) {
  return actionInputs({
    action: "compose-destroy",
    protectedComposeIds: ["cmp_prod"],
    protectedAppNames: ["payments"],
    protectedApplicationIds: ["app_prod"],
    confirmDestroy: false,
    ...overrides,
  });
}

describe("guards", () => {
  it("requires confirm-destroy for destructive operations", () => {
    expect(() => assertDestructiveAllowed(inputs())).toThrow(/confirm-destroy/);
    expect(() => assertDestructiveAllowed(inputs({ confirmDestroy: true }))).not.toThrow();
    expect(() => assertDestructiveAllowed(inputs({ dryRun: true }))).not.toThrow();
  });

  it("blocks protected compose ids and app names", () => {
    expect(() =>
      assertNotProtected(inputs({ action: "compose-deploy" }), { composeId: "cmp_prod" }),
    ).toThrow(/protected compose/);
    expect(() =>
      assertNotProtected(inputs({ action: "compose-deploy" }), { appName: "payments" }),
    ).toThrow(/protected app name/);
  });
});
