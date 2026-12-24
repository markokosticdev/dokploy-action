import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { deployCompose } from "../../src/operations/compose.js";
import type { OperationContext } from "../../src/operations/context.js";
import type { Clock } from "../../src/types.js";
import { actionInputs } from "./fixtures.js";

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
            ? [
                { deploymentId: "dep_1", status: "done", createdAt: "2026-01-01T00:00:00.000Z" },
                { deploymentId: "dep_2", status: "done", createdAt: "2026-01-02T00:00:00.000Z" },
              ]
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
            containerId: deployed ? "tasknew1" : "taskold1",
            name: deployed ? "web_web.1.tasknew1" : "web_web.1.taskold1",
            currentState: "Running 1 second ago",
            image: "ghcr.io/acme/web:2",
          },
        ]);
      }
      if (href.includes("docker.getContainersByAppNameMatch")) {
        return json([
          {
            containerId: deployed ? "ctr_new" : "ctr_old",
            name: deployed ? "web_web.1.tasknew1" : "web_web.1.taskold1",
            state: "running",
          },
        ]);
      }
      if (href.includes("docker.getConfig")) {
        const containerId = new URL(href).searchParams.get("containerId");
        if (containerId === "web_web") {
          return json({
            Version: { Index: deployed ? 8 : 7 },
            UpdateStatus: { State: "completed" },
            Spec: {
              Mode: { Replicated: { Replicas: 1 } },
              TaskTemplate: { ContainerSpec: { Image: "ghcr.io/acme/web:2" } },
            },
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ message: "not a service id" }), { status: 404 }));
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
      inputs: actionInputs({
        composeId: "cmp_1",
        verifySwarmRollout: true,
        rolloutVerification: "service",
        rolloutStableSeconds: 0,
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
      }),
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

  it("shares one wait-timeout deadline across deployment wait and Swarm wait", async () => {
    let deployed = false;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url, init) => {
      const href = requestUrl(url);
      const method = init?.method ?? "GET";
      if (href.includes("compose.one")) {
        return json({ composeId: "cmp_1", name: "web", appName: "web", composeStatus: deployed ? "done" : "running" });
      }
      if (href.includes("deployment.allByCompose")) {
        return json(
          deployed
            ? [{ deploymentId: "dep_2", status: "done", createdAt: "2026-01-02T00:00:00.000Z" }]
            : [],
        );
      }
      if (href.includes("compose.deploy") && method === "POST") {
        deployed = true;
        return json({});
      }
      if (href.includes("docker.getStackContainersByAppName")) {
        return json([
          {
            containerId: "tasknew1",
            name: "web_web.1.tasknew1",
            currentState: "Running 1 second ago",
          },
        ]);
      }
      if (href.includes("docker.getConfig")) {
        return json({
          Version: { Index: 2 },
          UpdateStatus: { State: "updating" },
          Spec: {
            Mode: { Replicated: { Replicas: 1 } },
            TaskTemplate: { ContainerSpec: { Image: "ghcr.io/acme/web:2" } },
          },
        });
      }
      return json({});
    });

    let current = 0;
    const clock: Clock = {
      now: () => current,
      sleep: () => {
        current += 1000;
        return Promise.resolve();
      },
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
      inputs: actionInputs({
        composeId: "cmp_1",
        waitTimeout: 3,
        verifySwarmRollout: true,
        rolloutStableSeconds: 0,
        swarmServices: "web:1",
      }),
      client,
      clock,
      target: { composeId: "cmp_1" },
      log: { info() {}, warning() {}, debug() {}, json() {} } as unknown as OperationContext["log"],
    };

    await expect(deployCompose(ctx)).rejects.toMatchObject({ status: "timeout" });
    expect(current).toBeLessThanOrEqual(4000);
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
