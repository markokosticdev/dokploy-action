import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { HttpError } from "../../src/errors.js";
import type { ContainerRecord } from "../../src/types.js";
import {
  evaluateRollout,
  imageMatches,
  parseSwarmServiceName,
  snapshotSwarm,
  waitForSwarmRollout,
} from "../../src/wait/swarm.js";

function container(partial: Partial<ContainerRecord> & { containerId: string }): ContainerRecord {
  return {
    currentState: "Running 2 seconds ago",
    desiredState: "Running",
    ...partial,
  };
}

function serviceInspect(partial: {
  version?: number;
  state?: string;
  replicas?: number;
  image?: string;
}): Record<string, unknown> {
  return {
    Version: { Index: partial.version ?? 2 },
    UpdateStatus: { State: partial.state ?? "completed" },
    Spec: {
      Mode: { Replicated: { Replicas: partial.replicas ?? 1 } },
      TaskTemplate: { ContainerSpec: { Image: partial.image ?? "ghcr.io/acme/web:2" } },
    },
  };
}

describe("swarm rollout evaluation", () => {
  it("treats running tasks as stable when replica counts match", () => {
    const result = evaluateRollout(
      [
        container({ containerId: "new-1", serviceName: "web" }),
        container({ containerId: "new-2", serviceName: "web" }),
      ],
      { containers: [container({ containerId: "old", serviceName: "web" })], taskIds: ["old"], services: [] },
      [{ name: "web", replicas: 2 }],
    );
    expect(result.stable).toBe(true);
    expect(result.rolledBack).toBe(false);
  });

  it("parses Swarm service names from stack task names", () => {
    expect(parseSwarmServiceName("shop_web.1.q7k2n9abcd", "shop")).toBe("web");
    expect(parseSwarmServiceName("shop_worker.1.r8m3p0efgh", "shop")).toBe("worker");
    expect(parseSwarmServiceName("shop_webhook.1.s9n4q1ijkl", "shop")).toBe("webhook");
    expect(parseSwarmServiceName("shop_web.1", "shop")).toBe("web");
    expect(parseSwarmServiceName("shop_worker.2", "shop")).toBe("worker");
    expect(parseSwarmServiceName("shop-web-1", "shop")).toBe("web");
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
      { containers: [], taskIds: [], services: [] },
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
      { containers: [container({ containerId: "old" })], taskIds: ["old"], services: [] },
    );
    expect(result.rolledBack).toBe(true);
  });

  it("fails when a new task error mentions rollback", () => {
    const result = evaluateRollout(
      [container({ containerId: "new", currentState: "Shutdown", error: "rollback: update paused" })],
      { containers: [], taskIds: [], services: [] },
    );
    expect(result.rolledBack).toBe(true);
  });

  it("matches images exactly or by digest and never from ImageID", () => {
    expect(imageMatches("ghcr.io/acme/web:2", "ghcr.io/acme/web:2")).toBe(true);
    expect(imageMatches("ghcr.io/acme/web:2", "web:2")).toBe(false);
    expect(imageMatches(undefined, "ghcr.io/acme/web:2")).toBe(false);
    expect(imageMatches("ghcr.io/acme/web@sha256:abc", "ghcr.io/acme/web@sha256:abc")).toBe(true);
    expect(imageMatches("ghcr.io/acme/web:2", "ghcr.io/acme/web@sha256:abc")).toBe(false);
    expect(imageMatches("ghcr.io/acme/web@sha256:abc", "other@sha256:abc")).toBe(true);
    expect(imageMatches("sha256:abc", "ghcr.io/acme/web@sha256:abc")).toBe(false);
    expect(imageMatches("ghcr.io/acme/web:2@sha256:abcd", "ghcr.io/acme/web:2")).toBe(true);
  });

  it("ignores historical shutdown tasks when counting live replicas", () => {
    const result = evaluateRollout(
      [
        container({
          containerId: "oldfail",
          name: "shop_web.1",
          currentState: "Failed 2 hours ago",
          state: "shutdown",
          error: "task: non-zero exit (1)",
        }),
        container({
          containerId: "olddown",
          name: "shop_web.1",
          currentState: "Shutdown 2 hours ago",
          state: "shutdown",
        }),
        container({
          containerId: "live1",
          name: "shop_web.1",
          currentState: "Running 12 seconds ago",
          state: "running",
        }),
      ],
      {
        containers: [
          container({
            containerId: "oldfail",
            name: "shop_web.1",
            currentState: "Failed 2 hours ago",
            state: "shutdown",
            error: "task: non-zero exit (1)",
          }),
        ],
        taskIds: ["oldfail", "olddown"],
        services: [],
      },
      [{ name: "web", replicas: 1 }],
      "shop",
    );
    expect(result.stable).toBe(true);
    expect(result.rolledBack).toBe(false);
  });
});

describe("waitForSwarmRollout tasks mode", () => {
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
      config: { Config: { Image: "ghcr.io/acme/web:2" }, Image: "sha256:deadbeef" },
    });
    const result = await waitForSwarmRollout({
      client,
      appName: "web",
      previous: { containers: [], taskIds: ["task_old"], services: [] },
      expectedImage: "ghcr.io/acme/web:2",
      swarmServices: "web:1",
      verification: "tasks",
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
      previous: { containers: [], taskIds: [], services: [] },
      swarmServices: "web:2,worker:1",
      verification: "tasks",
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
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "tasks",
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
      config: { Image: "sha256:deadbeef" },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 5,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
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
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 3,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("keeps polling on image mismatch and times out instead of rolling back immediately", async () => {
    const client = swarmClient({
      tasks: [{ containerId: "task_new", currentState: "Running 1s", image: "ghcr.io/acme/web:1", serviceName: "web" }],
      containers: [{ containerId: "ctr_new", state: "running", serviceName: "web", image: "ghcr.io/acme/web:1" }],
      config: { Config: { Image: "ghcr.io/acme/web:1" } },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "web",
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 5,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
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
        previous: { containers: [], taskIds: ["task_old"], services: [] },
        verification: "tasks",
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
        previous: { containers: [], taskIds: [], services: [] },
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 2,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });
});

describe("waitForSwarmRollout service mode", () => {
  it("succeeds after a version bump when the service is completed and healthy", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: serviceInspect({ version: 8, state: "completed", replicas: 1, image: "ghcr.io/acme/web:2" }),
    });
    const result = await waitForSwarmRollout({
      client,
      appName: "shop",
      previous: {
        containers: [],
        taskIds: ["task_old"],
        services: [{ name: "web", versionIndex: 7, updateState: "completed", image: "ghcr.io/acme/web:1" }],
      },
      expectedImage: "ghcr.io/acme/web:2",
      swarmServices: "web:1",
      verification: "service",
      stableSeconds: 0,
      timeoutMs: 5_000,
      pollIntervalMs: 1,
      clock: advancingClock(),
    });
    expect(result).toHaveLength(1);
  });

  it("keeps polling a stale pre-deploy paused state until the update starts", async () => {
    let polls = 0;
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspectFor: () => {
        polls += 1;
        if (polls < 3) {
          return serviceInspect({ version: 4, state: "paused", image: "ghcr.io/acme/web:1" });
        }
        if (polls < 5) {
          return serviceInspect({ version: 5, state: "updating", image: "ghcr.io/acme/web:2" });
        }
        return serviceInspect({ version: 5, state: "completed", image: "ghcr.io/acme/web:2" });
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 4, updateState: "paused", image: "ghcr.io/acme/web:1" }],
        },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("fails paused only after a new update has started", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspectFor: () => serviceInspect({ version: 9, state: "paused", image: "ghcr.io/acme/web:2" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 8, updateState: "completed", image: "ghcr.io/acme/web:1" }],
        },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "rolled-back" });
  });

  it("fails rollback_completed after the update started", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: serviceInspect({ version: 11, state: "rollback_completed", image: "ghcr.io/acme/web:1" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 10, updateState: "updating", image: "ghcr.io/acme/web:2" }],
        },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "rolled-back" });
  });

  it("keeps polling while the service is updating or rollback_started", async () => {
    let polls = 0;
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspectFor: () => {
        polls += 1;
        if (polls === 1) {
          return serviceInspect({ version: 3, state: "updating" });
        }
        if (polls === 2) {
          return serviceInspect({ version: 3, state: "rollback_started" });
        }
        return serviceInspect({ version: 3, state: "completed" });
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 2, updateState: "completed" }],
        },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("times out when a failed snapshot leaves an unchanged completed service", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_old",
          name: "shop_web.1.task_old",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_old",
        },
      ],
      inspect: serviceInspect({ version: 4, state: "completed", image: "ghcr.io/acme/web:1" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [], snapshotFailed: true },
        expectedImage: "ghcr.io/acme/web:1",
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("does not treat a missing service snapshot as a first deploy when tasks already existed", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_old",
          name: "shop_web.1.task_old",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_old",
        },
      ],
      inspect: serviceInspect({ version: 4, state: "completed", image: "ghcr.io/acme/web:1" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [
            {
              containerId: "task_old",
              name: "shop_web.1.task_old",
              currentState: "Running 1s",
              serviceName: "shop_web.1.task_old",
            },
          ],
          taskIds: ["task_old"],
          services: [],
        },
        expectedImage: "ghcr.io/acme/web:1",
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("treats a first deploy with an empty service snapshot as observed progress", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: serviceInspect({ version: 1, state: "completed", image: "ghcr.io/acme/web:2" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("does not accept a container inspect payload as service verification", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: { Config: { Image: "ghcr.io/acme/web:2" }, Image: "sha256:deadbeef" },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("requires observed progress before treating a completed service as stable", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_old",
          name: "shop_web.1.task_old",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_old",
        },
      ],
      inspect: serviceInspect({ version: 4, state: "completed", image: "ghcr.io/acme/web:1" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: ["task_old"],
          services: [{ name: "web", versionIndex: 4, updateState: "completed", image: "ghcr.io/acme/web:1" }],
        },
        expectedImage: "ghcr.io/acme/web:1",
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("accepts a same-digest redeploy that is already healthy", async () => {
    const digest = "ghcr.io/acme/web@sha256:abc123";
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_old",
          name: "shop_web.1.task_old",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_old",
        },
      ],
      inspect: serviceInspect({ version: 4, state: "completed", image: digest }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: ["task_old"],
          services: [{ name: "web", versionIndex: 4, updateState: "completed", image: digest }],
        },
        expectedImage: digest,
        swarmServices: "web",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("polls missing services until the deadline instead of crashing", async () => {
    const client = serviceClient({
      tasks: [],
      inspectFor: () => ({ status: 404, body: { message: "Services not found" } }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [] },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 3,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("treats image mismatch as not stable yet and times out if it persists", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: serviceInspect({ version: 6, state: "completed", image: "ghcr.io/acme/web:1" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 5, updateState: "completed", image: "ghcr.io/acme/web:1" }],
        },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("requires a digest match when expected-image includes sha256", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      inspect: serviceInspect({ version: 6, state: "completed", image: "ghcr.io/acme/web:2" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 5, updateState: "completed", image: "ghcr.io/acme/web:1" }],
        },
        expectedImage: "ghcr.io/acme/web:2@sha256:abcd",
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("scopes expected-image checks to expected-image-services", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_web",
          name: "shop_web.1.task_web",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_web",
        },
        {
          containerId: "task_worker",
          name: "shop_worker.1.task_worker",
          currentState: "Running 1s",
          serviceName: "shop_worker.1.task_worker",
        },
      ],
      inspectFor: (id) => {
        if (id === "shop_web") {
          return serviceInspect({ version: 3, image: "ghcr.io/acme/web:2" });
        }
        return serviceInspect({ version: 3, image: "ghcr.io/acme/worker:9" });
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [
            { name: "web", versionIndex: 2, updateState: "completed" },
            { name: "worker", versionIndex: 2, updateState: "completed" },
          ],
        },
        expectedImage: "ghcr.io/acme/web:2",
        expectedImageServices: "web",
        swarmServices: "web,worker",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(2);
  });

  it("enforces replicas from the service spec when :N is omitted", async () => {
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_web_1",
          name: "shop_web.1.task_web_1",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_web_1",
        },
      ],
      inspect: serviceInspect({ version: 3, replicas: 2, image: "ghcr.io/acme/web:2" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 2, updateState: "completed" }],
        },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 4,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ status: "timeout" });
  });

  it("retries transient inspect errors until the wait timeout", async () => {
    let polls = 0;
    const client = serviceClient({
      tasks: [
        {
          containerId: "task_new",
          name: "shop_web.1.task_new",
          currentState: "Running 1s",
          serviceName: "shop_web.1.task_new",
        },
      ],
      listStatus: () => {
        polls += 1;
        if (polls === 1) {
          return { status: 500, body: { message: "Remote command failed" } };
        }
        if (polls === 2) {
          return { status: 400, body: { message: "SSH connection reset" } };
        }
        return { status: 200, body: [] };
      },
      inspect: serviceInspect({ version: 3, state: "completed" }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [],
          taskIds: [],
          services: [{ name: "web", versionIndex: 2, updateState: "completed" }],
        },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("fails fast on 401 during polling", async () => {
    const client = serviceClient({
      tasks: [],
      listStatus: () => ({ status: 401, body: { message: "unauthorized" } }),
      inspect: serviceInspect({}),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], services: [] },
        swarmServices: "web",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toBeInstanceOf(HttpError);
  });
});

describe("snapshotSwarm", () => {
  it("warns and continues when the pre-deploy snapshot fails", async () => {
    const warnings: string[] = [];
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error("network down")),
    });
    const snapshot = await snapshotSwarm(client, "shop", undefined, {
      verification: "service",
      swarmServices: "web",
      log: { warning: (message) => warnings.push(message) },
    });
    expect(snapshot.snapshotFailed).toBe(true);
    expect(warnings[0]).toMatch(/snapshot failed/i);
  });

  it("retries a transient snapshot failure before giving up", async () => {
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
      const href = requestUrl(url);
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(json({ message: "Remote command failed" }, 500));
      }
      if (href.includes("docker.getStackContainersByAppName")) {
        return Promise.resolve(
          json([
            {
              containerId: "task_old",
              name: "shop_web.1.task_old",
              currentState: "Running 1s",
              serviceName: "shop_web.1.task_old",
            },
          ]),
        );
      }
      if (href.includes("docker.getConfig")) {
        return Promise.resolve(json(serviceInspect({ version: 4, state: "completed" })));
      }
      return Promise.resolve(json([]));
    });
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl,
    });
    const snapshot = await snapshotSwarm(client, "shop", undefined, {
      verification: "service",
      swarmServices: "web",
    });
    expect(snapshot.snapshotFailed).toBeUndefined();
    expect(snapshot.services).toEqual([
      expect.objectContaining({ name: "web", versionIndex: 4, updateState: "completed" }),
    ]);
  });
});

describe("live Dokploy Swarm API shapes", () => {
  it("verifies a stack rollout from two-part task names and historical shutdown rows", async () => {
    const client = liveDokployClient({
      stack: [
        liveStackTask("oldweb", "shop_web.1", "Shutdown 3 hours ago", "shutdown", "task: non-zero exit (1)"),
        liveStackTask("oldapi", "shop_api.1", "Failed 3 hours ago", "shutdown", "No such image"),
        liveStackTask("newweb", "shop_web.1", "Running 8 seconds ago", "running"),
        liveStackTask("newapi", "shop_api.1", "Running 8 seconds ago", "running"),
      ],
      match: [
        liveMatchContainer("ctrwebnew001", "shop_web.1.newweb"),
        liveMatchContainer("ctrapinew001", "shop_api.1.newapi"),
      ],
      serviceTasks: {},
      inspectFor: (id) => {
        if (id === "shop_web" || id === "shop_api") {
          return { Config: { Image: "ghcr.io/acme/web:2" }, Image: "sha256:deadbeef" };
        }
        return {
          Config: { Image: "ghcr.io/acme/web:2" },
          Image: "sha256:cafebabe",
          RepoDigests: ["ghcr.io/acme/web@sha256:abcd"],
        };
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [
            liveStackTask("oldweb", "shop_web.1", "Running 1 hour ago", "running"),
            liveStackTask("oldapi", "shop_api.1", "Running 1 hour ago", "running"),
          ],
          taskIds: ["oldweb", "oldapi"],
          liveIds: ["oldweb", "oldapi"],
          services: [
            { name: "web", liveIds: ["oldweb"] },
            { name: "api", liveIds: ["oldapi"] },
          ],
        },
        expectedImage: "ghcr.io/acme/web@sha256:abcd",
        swarmServices: "web:1,api:1",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(2);
  });

  it("queries prefixed service names when stack and match lists are empty", async () => {
    const queried: string[] = [];
    const client = liveDokployClient({
      stack: [],
      match: [],
      serviceTasks: {
        shop_web: [liveStackTask("newweb", "shop_web.1", "Running 4 seconds ago", "running")],
      },
      onServiceQuery: (appName) => queried.push(appName),
      inspectFor: (id) => {
        if (id === "shop_web") {
          return {
            Version: { Index: 4 },
            UpdateStatus: { State: "completed" },
            Spec: {
              Mode: { Replicated: { Replicas: 1 } },
              TaskTemplate: { ContainerSpec: { Image: "ghcr.io/acme/web:2" } },
            },
          };
        }
        return { status: 404, body: { message: "not found" } };
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], liveIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
    expect(queried).toContain("shop_web");
    expect(queried).not.toContain("shop");
  });

  it("falls back to docker-compose containers when the target is not a Swarm stack", async () => {
    const client = liveDokployClient({
      stack: [],
      match: [],
      compose: [
        {
          containerId: "ctrcompose01",
          name: "shop-web-1",
          state: "running",
          status: "Up 9 seconds",
        },
      ],
      inspectFor: () => ({
        Config: { Image: "ghcr.io/acme/web:2" },
        RepoDigests: ["ghcr.io/acme/web@sha256:abcd"],
      }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], liveIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("uses container id changes as progress when service inspect has no Version or UpdateStatus", async () => {
    const client = liveDokployClient({
      stack: [liveStackTask("newweb", "shop_web.1", "Running 3 seconds ago", "running")],
      match: [liveMatchContainer("ctrwebnew001", "shop_web.1.newweb")],
      inspectFor: (id) => {
        if (id === "shop_web") {
          return {
            Spec: {
              Mode: { Replicated: { Replicas: 1 } },
              TaskTemplate: { ContainerSpec: { Image: "ghcr.io/acme/web:2" } },
            },
          };
        }
        return { Config: { Image: "ghcr.io/acme/web:2" } };
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [liveStackTask("oldweb", "shop_web.1", "Running 1 hour ago", "running")],
          taskIds: ["oldweb"],
          liveIds: ["oldweb"],
          services: [{ name: "web", liveIds: ["oldweb"] }],
        },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("does not hang when service inspect is a container payload and live containers match expected-image", async () => {
    const client = liveDokployClient({
      stack: [liveStackTask("newweb", "shop_web.1", "Running 3 seconds ago", "running")],
      match: [liveMatchContainer("ctrwebnew001", "shop_web.1.newweb")],
      inspectFor: () => ({
        Config: { Image: "ghcr.io/acme/web:2" },
        Image: "sha256:deadbeef",
        RepoDigests: ["ghcr.io/acme/web@sha256:abcd"],
      }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [liveStackTask("oldweb", "shop_web.1", "Running 1 hour ago", "running")],
          taskIds: ["oldweb"],
          liveIds: ["oldweb"],
          services: [{ name: "web", liveIds: ["oldweb"] }],
        },
        expectedImage: "ghcr.io/acme/web@sha256:abcd",
        swarmServices: "web:1",
        verification: "service",
        requireProgress: true,
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
  });

  it("caches docker.getConfig by container id across polls", async () => {
    const inspected: string[] = [];
    const client = liveDokployClient({
      stack: [liveStackTask("newweb", "shop_web.1", "Running 3 seconds ago", "running")],
      match: [liveMatchContainer("ctrwebnew001", "shop_web.1.newweb")],
      inspectFor: (id) => {
        inspected.push(id);
        return {
          Config: { Image: "ghcr.io/acme/web:2" },
          RepoDigests: ["ghcr.io/acme/web@sha256:abcd"],
        };
      },
    });
    await waitForSwarmRollout({
      client,
      appName: "shop",
      previous: { containers: [], taskIds: [], liveIds: [], services: [] },
      expectedImage: "ghcr.io/acme/web@sha256:abcd",
      swarmServices: "web:1",
      verification: "tasks",
      stableSeconds: 2,
      timeoutMs: 5_000,
      pollIntervalMs: 1,
      clock: steppingClock(1000),
    });
    expect(inspected.filter((id) => id === "ctrwebnew001")).toEqual(["ctrwebnew001"]);
  });

  it("includes a secret-safe diagnostic when the rollout times out", async () => {
    const client = liveDokployClient({
      stack: [
        liveStackTask("oldweb", "shop_web.1", "Shutdown 3 hours ago", "shutdown"),
        liveStackTask("newweb", "shop_web.1", "Pending 2 seconds ago", "running"),
      ],
      match: [],
      inspectFor: () => ({ status: 404, body: { message: "not found" } }),
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: { containers: [], taskIds: [], liveIds: [], services: [] },
        expectedImage: "ghcr.io/acme/web:2",
        swarmServices: "web:1",
        verification: "service",
        stableSeconds: 0,
        timeoutMs: 3,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof Error &&
        "status" in error &&
        error.status === "timeout" &&
        /Timed out waiting for Swarm rollout: .*web 0\/1 running.*expected image ghcr.io\/acme\/web:2/.test(error.message)
      );
    });
  });

  it("inspects live running match containers for task verification when list rows have no image", async () => {
    const inspected: string[] = [];
    const client = liveDokployClient({
      stack: [
        liveStackTask("oldweb", "shop_web.1", "Failed 4 hours ago", "shutdown", "boom"),
        liveStackTask("newweb", "shop_web.1", "Running 5 seconds ago", "running"),
      ],
      match: [liveMatchContainer("ctrwebnew001", "shop_web.1.newweb")],
      inspectFor: (id) => {
        inspected.push(id);
        if (id === "newweb" || id === "oldweb") {
          return { status: 404, body: { message: "task id is not a container id" } };
        }
        return {
          Config: { Image: "ghcr.io/acme/web:2" },
          Image: "sha256:deadbeef",
          RepoDigests: ["ghcr.io/acme/web@sha256:abcd"],
        };
      },
    });
    await expect(
      waitForSwarmRollout({
        client,
        appName: "shop",
        previous: {
          containers: [liveStackTask("oldweb", "shop_web.1", "Failed 4 hours ago", "shutdown", "boom")],
          taskIds: ["oldweb"],
          liveIds: [],
          services: [],
        },
        expectedImage: "ghcr.io/acme/web@sha256:abcd",
        swarmServices: "web:1",
        verification: "tasks",
        stableSeconds: 0,
        timeoutMs: 5_000,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).resolves.toHaveLength(1);
    expect(inspected).toEqual(["ctrwebnew001"]);
  });
});

function liveStackTask(
  id: string,
  name: string,
  currentState: string,
  state: string,
  error = "",
): ContainerRecord {
  return { containerId: id, name, state, node: "worker-1", currentState, error };
}

function liveMatchContainer(id: string, name: string): ContainerRecord {
  return { containerId: id, name, node: "worker-1", state: "running", status: "Up 5 seconds" };
}

function liveDokployClient(options: {
  stack: unknown[];
  match: unknown[];
  compose?: unknown[];
  serviceTasks?: Record<string, unknown[]>;
  inspectFor: (containerId: string) => Record<string, unknown> | { status: number; body: unknown };
  onServiceQuery?: (appName: string) => void;
}): DokployClient {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
    const href = requestUrl(url);
    const parsed = new URL(href);
    if (href.includes("docker.getStackContainersByAppName")) {
      return Promise.resolve(json(options.stack));
    }
    if (href.includes("docker.getContainersByAppNameMatch")) {
      const appType = parsed.searchParams.get("appType");
      if (appType === "docker-compose") {
        return Promise.resolve(json(options.compose ?? []));
      }
      return Promise.resolve(json(options.match));
    }
    if (href.includes("docker.getServiceContainersByAppName")) {
      const appName = parsed.searchParams.get("appName") ?? "";
      options.onServiceQuery?.(appName);
      return Promise.resolve(json(options.serviceTasks?.[appName] ?? []));
    }
    if (href.includes("docker.getConfig")) {
      const containerId = parsed.searchParams.get("containerId") ?? "";
      const result = options.inspectFor(containerId);
      if (isStatusBody(result)) {
        return Promise.resolve(json(result.body, result.status));
      }
      return Promise.resolve(json(result));
    }
    return Promise.resolve(json([]));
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

function steppingClock(step: number) {
  let current = 0;
  return {
    now: () => current,
    sleep: () => {
      current += step;
      return Promise.resolve();
    },
  };
}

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

function serviceClient(options: {
  tasks: unknown[];
  inspect?: Record<string, unknown>;
  inspectFor?: (containerId: string) => Record<string, unknown> | { status: number; body: unknown };
  listStatus?: () => { status: number; body: unknown };
}): DokployClient {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation((url) => {
    const href = requestUrl(url);
    if (href.includes("docker.getStackContainersByAppName")) {
      if (options.listStatus) {
        const result = options.listStatus();
        if (result.status !== 200) {
          return Promise.resolve(json(result.body, result.status));
        }
        return Promise.resolve(json(options.tasks));
      }
      return Promise.resolve(json(options.tasks));
    }
    if (href.includes("docker.getContainersByAppNameMatch")) {
      return Promise.resolve(json([]));
    }
    if (href.includes("docker.getConfig")) {
      const containerId = new URL(href).searchParams.get("containerId") ?? "";
      if (options.inspectFor) {
        const result = options.inspectFor(containerId);
        if (isStatusBody(result)) {
          return Promise.resolve(json(result.body, result.status));
        }
        return Promise.resolve(json(result));
      }
      return Promise.resolve(json(options.inspect ?? {}));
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

function isStatusBody(value: Record<string, unknown> | { status: number; body: unknown }): value is {
  status: number;
  body: unknown;
} {
  return "status" in value && "body" in value && typeof value.status === "number";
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
