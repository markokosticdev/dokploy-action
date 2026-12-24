import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import type { ContainerRecord } from "../../src/types.js";
import { evaluateRollout, imageMatches, waitForSwarmRollout } from "../../src/wait/swarm.js";

function container(partial: Partial<ContainerRecord> & { containerId: string }): ContainerRecord {
  return {
    currentState: "Running 2 seconds ago",
    desiredState: "Running",
    ...partial,
  };
}

describe("swarm rollout evaluation", () => {
  it("treats running tasks as stable when replica counts match", () => {
    const result = evaluateRollout(
      [
        container({ containerId: "new-1", serviceName: "web" }),
        container({ containerId: "new-2", serviceName: "web" }),
      ],
      { containers: [container({ containerId: "old", serviceName: "web" })], taskIds: ["old"] },
      [{ name: "web", replicas: 2 }],
    );
    expect(result.stable).toBe(true);
    expect(result.rolledBack).toBe(false);
  });

  it("detects a rollback when previous tasks return after failures", () => {
    const result = evaluateRollout(
      [
        container({ containerId: "old", currentState: "Running 1 minute ago" }),
        container({ containerId: "new", currentState: "Failed 2 seconds ago", error: "task failed" }),
      ],
      { containers: [container({ containerId: "old" })], taskIds: ["old"] },
    );
    expect(result.rolledBack).toBe(true);
  });

  it("fails when a new task error mentions rollback", () => {
    const result = evaluateRollout(
      [container({ containerId: "new", currentState: "Shutdown", error: "rollback: update paused" })],
      { containers: [], taskIds: [] },
    );
    expect(result.rolledBack).toBe(true);
  });

  it("matches images exactly or by digest", () => {
    expect(imageMatches("ghcr.io/acme/web:2", "ghcr.io/acme/web:2")).toBe(true);
    expect(imageMatches("ghcr.io/acme/web:2", "web:2")).toBe(false);
    expect(
      imageMatches(
        "ghcr.io/acme/web@sha256:abc",
        "ghcr.io/acme/web@sha256:abc",
      ),
    ).toBe(true);
    expect(imageMatches("ghcr.io/acme/web:2", "ignored", "sha256:abc")).toBe(false);
    expect(imageMatches("ghcr.io/acme/web@sha256:abc", "other@sha256:abc")).toBe(true);
  });
});

describe("waitForSwarmRollout", () => {
  it("succeeds when running tasks match the expected image", async () => {
    const client = swarmClient({
      containers: [{ containerId: "task_new", currentState: "Running 1s", image: "ghcr.io/acme/web:2", serviceName: "web" }],
      config: { Config: { Image: "ghcr.io/acme/web:2" } },
    });
    const result = await waitForSwarmRollout({
      client,
      appName: "web",
      previous: { containers: [], taskIds: ["task_old"] },
      expectedImage: "ghcr.io/acme/web:2",
      swarmServices: "web:1",
      stableSeconds: 0,
      timeoutMs: 5_000,
      pollIntervalMs: 1,
      clock: advancingClock(),
    });
    expect(result).toHaveLength(1);
  });

  it("fails rolled-back on image mismatch", async () => {
    const client = swarmClient({
      containers: [{ containerId: "task_new", currentState: "Running 1s", image: "ghcr.io/acme/web:1", serviceName: "web" }],
      config: { Config: { Image: "ghcr.io/acme/web:1" } },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "web",
        previous: { containers: [], taskIds: [] },
        expectedImage: "ghcr.io/acme/web:2",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "rolled-back" });
  });

  it("fails rolled-back when a new task is rejected", async () => {
    const client = swarmClient({
      containers: [{ containerId: "task_new", currentState: "Rejected 1s", error: "no resources", serviceName: "web" }],
      config: {},
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "web",
        previous: { containers: [], taskIds: ["task_old"] },
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "rolled-back" });
  });

  it("times out when tasks never become running", async () => {
    const client = swarmClient({
      containers: [{ containerId: "task_new", currentState: "Pending 1s", serviceName: "web" }],
      config: {},
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "web",
        previous: { containers: [], taskIds: [] },
        stableSeconds: 0,
        timeoutMs: 2,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });
});

function swarmClient(options: { containers: unknown[]; config: unknown }): DokployClient {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
    const href = requestUrl(url);
    if (href.includes("docker.getStackContainersByAppName") || href.includes("docker.getContainersByAppNameMatch")) {
      return Promise.resolve(json(options.containers));
    }
    if (href.includes("docker.getConfig")) {
      return Promise.resolve(json(options.config));
    }
    return Promise.resolve(json({}));
  });
  return new DokployClient({
    baseUrl: "https://dokploy.example.com",
    apiKey: "k",
    requestTimeoutMs: 1000,
    retries: 0,
    allowInsecureHttp: false,
    fetchImpl,
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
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

function advancingClock() {
  let current = 0;
  return {
    now: () => {
      current += 1;
      return current;
    },
    sleep: () => Promise.resolve(),
  };
}
