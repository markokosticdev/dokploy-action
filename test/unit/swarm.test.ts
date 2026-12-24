import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import type { ContainerRecord } from "../../src/types.js";
import {
  evaluateRollout,
  imageMatches,
  parseSwarmServiceName,
  waitForSwarmRollout,
} from "../../src/wait/swarm.js";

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

  it("parses Swarm service names from stack task names", () => {
    expect(parseSwarmServiceName("shop_web.1.q7k2n9abcd", "shop")).toBe("web");
    expect(parseSwarmServiceName("shop_worker.1.r8m3p0efgh", "shop")).toBe("worker");
    expect(parseSwarmServiceName("shop_webhook.1.s9n4q1ijkl", "shop")).toBe("webhook");
    const result = evaluateRollout(
      [
        container({
          containerId: "task-web-1",
          name: "shop_web.1.q7k2n9abcd",
          serviceName: "shop_web.1.q7k2n9abcd",
        }),
        container({
          containerId: "task-web-2",
          name: "shop_web.2.t0o5r2mnop",
          serviceName: "shop_web.2.t0o5r2mnop",
        }),
        container({
          containerId: "task-worker-1",
          name: "shop_worker.1.u1p6s3qrst",
          serviceName: "shop_worker.1.u1p6s3qrst",
        }),
        container({
          containerId: "task-hook-1",
          name: "shop_webhook.1.v2q7t4uvwx",
          serviceName: "shop_webhook.1.v2q7t4uvwx",
        }),
      ],
      { containers: [], taskIds: [] },
      [
        { name: "web", replicas: 2 },
        { name: "worker", replicas: 1 },
      ],
      "shop",
    );
    expect(result.stable).toBe(true);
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
    expect(imageMatches(undefined, "ghcr.io/acme/web:2")).toBe(false);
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
      tasks: [{ containerId: "task_new", currentState: "Running 1s", image: "ghcr.io/acme/web:2", serviceName: "web" }],
      containers: [
        {
          containerId: "ctr_new",
          name: "web",
          state: "running",
          currentState: "Running 1s",
          image: "ghcr.io/acme/web:2",
          serviceName: "web",
        },
      ],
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

  it("matches swarm-services against realistic stack task names", async () => {
    const client = swarmClient({
      tasks: [
        {
          containerId: "taskweb1",
          name: "shop_web.1.q7k2n9abcd",
          currentState: "Running 1s",
          serviceName: "shop_web.1.q7k2n9abcd",
        },
        {
          containerId: "taskweb2",
          name: "shop_web.2.t0o5r2mnop",
          currentState: "Running 1s",
          serviceName: "shop_web.2.t0o5r2mnop",
        },
        {
          containerId: "taskworker1",
          name: "shop_worker.1.u1p6s3qrst",
          currentState: "Running 1s",
          serviceName: "shop_worker.1.u1p6s3qrst",
        },
        {
          containerId: "taskhook1",
          name: "shop_webhook.1.v2q7t4uvwx",
          currentState: "Running 1s",
          serviceName: "shop_webhook.1.v2q7t4uvwx",
        },
      ],
      containers: [
        { containerId: "ctrweb1", name: "shop_web.1.q7k2n9abcd", state: "running" },
        { containerId: "ctrweb2", name: "shop_web.2.t0o5r2mnop", state: "running" },
        { containerId: "ctrworker1", name: "shop_worker.1.u1p6s3qrst", state: "running" },
      ],
      config: { Config: { Image: "ghcr.io/acme/web:2" } },
    });
    const result = await waitForSwarmRollout({
      client,
      appName: "shop",
      previous: { containers: [], taskIds: [] },
      swarmServices: "web:2,worker:1",
      stableSeconds: 0,
      timeoutMs: 5_000,
      pollIntervalMs: 1,
      clock: advancingClock(),
    });
    expect(result.map((item) => item.name)).toEqual([
      "shop_web.1.q7k2n9abcd",
      "shop_web.2.t0o5r2mnop",
      "shop_worker.1.u1p6s3qrst",
    ]);
  });

  it("inspects docker.getConfig with a real container id, not the stack task id", async () => {
    const inspected: string[] = [];
    const client = swarmClient({
      tasks: [
        {
          containerId: "q7k2n9abcd",
          taskId: "q7k2n9abcd",
          name: "shop_web.1.q7k2n9abcd",
          currentState: "Running 1s",
          image: "ghcr.io/acme/web:2",
        },
      ],
      containers: [
        {
          containerId: "c0ffee12docker",
          Id: "c0ffee12docker",
          name: "shop_web.1.q7k2n9abcd",
          state: "running",
        },
      ],
      configFor: (containerId) => {
        inspected.push(containerId);
        if (containerId === "q7k2n9abcd") {
          return { status: 404, body: { message: "task id is not a container id" } };
        }
        return { status: 200, body: { Config: { Image: "ghcr.io/acme/web:2" } } };
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
    expect(inspected).toEqual(["c0ffee12docker"]);
  });

  it("does not treat a missing image as a match when inspect cannot run", async () => {
    const client = swarmClient({
      tasks: [
        {
          containerId: "q7k2n9abcd",
          name: "shop_web.1.q7k2n9abcd",
          currentState: "Running 1s",
          image: "ghcr.io/acme/web:2",
        },
      ],
      containers: [
        {
          containerId: "c0ffee12docker",
          name: "shop_web.1.q7k2n9abcd",
          state: "running",
        },
      ],
      config: {},
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "rolled-back" });
  });

  it("does not succeed from stack task images when no Docker containers can be inspected", async () => {
    const client = swarmClient({
      tasks: [
        {
          containerId: "q7k2n9abcd",
          name: "shop_web.1.q7k2n9abcd",
          currentState: "Running 1s",
          image: "ghcr.io/acme/web:2",
        },
      ],
      containers: [],
      config: { Config: { Image: "ghcr.io/acme/web:2" } },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        stableSeconds: 0,
        timeoutMs: 3,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("fails rolled-back on image mismatch", async () => {
    const client = swarmClient({
      tasks: [{ containerId: "task_new", currentState: "Running 1s", image: "ghcr.io/acme/web:1", serviceName: "web" }],
      containers: [{ containerId: "ctr_new", state: "running", serviceName: "web", image: "ghcr.io/acme/web:1" }],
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
      tasks: [{ containerId: "task_new", currentState: "Rejected 1s", error: "no resources", serviceName: "web" }],
      containers: [],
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
      tasks: [{ containerId: "task_new", currentState: "Pending 1s", serviceName: "web" }],
      containers: [],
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

function swarmClient(options: {
  tasks: unknown[];
  containers: unknown[];
  config?: unknown;
  configFor?: (containerId: string) => { status: number; body: unknown };
}): DokployClient {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
    const href = requestUrl(url);
    if (href.includes("docker.getStackContainersByAppName")) {
      return Promise.resolve(json(options.tasks));
    }
    if (href.includes("docker.getContainersByAppNameMatch")) {
      return Promise.resolve(json(options.containers));
    }
    if (href.includes("docker.getConfig")) {
      const containerId = new URL(href).searchParams.get("containerId") ?? "";
      if (options.configFor) {
        const result = options.configFor(containerId);
        return Promise.resolve(json(result.body, result.status));
      }
      return Promise.resolve(json(options.config ?? {}));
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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
