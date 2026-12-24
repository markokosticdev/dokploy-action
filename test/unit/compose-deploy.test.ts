import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { deployCompose } from "../../src/operations/compose.js";
import type { OperationContext } from "../../src/operations/context.js";
import type { ActionInputs } from "../../src/inputs.js";
import type { Clock } from "../../src/types.js";

function inputs(overrides: Partial<ActionInputs> = {}): ActionInputs {
  return {
    action: "compose-deploy",
    dokployUrl: "https://dokploy.example.com",
    apiKey: "k",
    composeId: "cmp_1",
    wait: true,
    waitTimeout: 30,
    pollInterval: 1,
    requestTimeout: 5,
    retries: 0,
    dryRun: false,
    protectedComposeIds: [],
    protectedAppNames: [],
    protectedApplicationIds: [],
    confirmDestroy: false,
    summary: false,
    commentOnPr: false,
    commentMarker: "<!-- dokploy-action -->",
    failOnError: true,
    allowInsecureHttp: false,
    verifySwarmRollout: true,
    rolloutStableSeconds: 0,
    expectedImage: "ghcr.io/acme/web:2",
    redeploy: false,
    freshVolumes: false,
    deleteVolumes: false,
    envMergeMode: "merge",
    envDeleteKeys: [],
    tail: 50,
    ttlHours: 72,
    ephemeralPrefix: "preview-",
    expiresAtKey: "EPHEMERAL_EXPIRES_AT",
    extra: {},
    ...overrides,
  };
}

describe("compose-deploy", () => {
  it("triggers deploy, waits for a new deployment, and verifies the swarm image", async () => {
    let deployed = false;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      const href = requestUrl(url);
      const method = init?.method ?? "GET";
      if (href.includes("compose.one")) {
        return json({
          composeId: "cmp_1",
          name: "web",
          appName: "web",
          composeStatus: deployed ? "done" : "idle",
        });
      }
      if (href.includes("deployment.allByCompose")) {
        return json(
          deployed
            ? [{ deploymentId: "dep_2", status: "done", createdAt: "2026-01-02T00:00:00.000Z" }]
            : [{ deploymentId: "dep_1", status: "done", createdAt: "2026-01-01T00:00:00.000Z" }],
        );
      }
      if (href.includes("compose.deploy") && method === "POST") {
        deployed = true;
        return json({});
      }
      if (href.includes("docker.getStackContainersByAppName")) {
        return json([
          {
            containerId: deployed ? "task_new" : "task_old",
            state: "running",
            image: "ghcr.io/acme/web:2",
          },
        ]);
      }
      if (href.includes("docker.getConfig")) {
        return json({ Config: { Image: "ghcr.io/acme/web:2" } });
      }
      if (href.includes("domain.byComposeId")) {
        return json([{ domainId: "d1", host: "web.example.com", https: true }]);
      }
      return json({});
    });

    const clock: Clock = {
      now: (() => {
        let current = 0;
        return () => {
          current += 1000;
          return current;
        };
      })(),
      sleep: () => Promise.resolve(),
    };

    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });

    const ctx: OperationContext = {
      inputs: inputs(),
      client,
      clock,
      target: { composeId: "cmp_1" },
      log: { info() {}, warning() {}, debug() {}, json() {} } as unknown as OperationContext["log"],
    };

    const result = await deployCompose(ctx);
    expect(result.status).toBe("success");
    expect(result.deploymentId).toBe("dep_2");
    expect(result.url).toBe("https://web.example.com");
  });
});

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
  );
}

function requestUrl(url: string | URL | Request): string {
  if (typeof url === "string") {
    return url;
  }
  if (url instanceof URL) {
    return url.toString();
  }
  return url.url;
}
