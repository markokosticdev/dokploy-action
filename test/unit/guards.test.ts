import { describe, expect, it } from "vitest";
import { assertDestructiveAllowed, assertNotProtected } from "../../src/guards/index.js";
import type { ActionInputs } from "../../src/inputs.js";

function inputs(overrides: Partial<ActionInputs> = {}): ActionInputs {
  return {
    action: "compose-destroy",
    dokployUrl: "https://dokploy.example.com",
    apiKey: "k",
    wait: true,
    waitTimeout: 1200,
    pollInterval: 10,
    requestTimeout: 60,
    retries: 3,
    dryRun: false,
    protectedComposeIds: ["cmp_prod"],
    protectedAppNames: ["payments"],
    protectedApplicationIds: ["app_prod"],
    confirmDestroy: false,
    summary: true,
    commentOnPr: false,
    commentMarker: "<!-- dokploy-action -->",
    failOnError: true,
    allowInsecureHttp: false,
    verifySwarmRollout: false,
    rolloutStableSeconds: 30,
    redeploy: false,
    freshVolumes: false,
    deleteVolumes: false,
    envMergeMode: "merge",
    envDeleteKeys: [],
    tail: 200,
    ttlHours: 72,
    ephemeralPrefix: "preview-",
    expiresAtKey: "EPHEMERAL_EXPIRES_AT",
    extra: {},
    ...overrides,
  };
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
