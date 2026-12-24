import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { HttpError } from "../../src/errors.js";
import { waitForNewDeployment } from "../../src/wait/deployment.js";

describe("deployment wait", () => {
  it("does not treat a pre-trigger deployment as the new one", async () => {
    const client = dummyClient();
    let polls = 0;
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => {
          polls += 1;
          return Promise.resolve([{ deploymentId: "dep_old", status: "done", createdAt: "2026-01-01T00:00:00.000Z" }]);
        },
        timeoutMs: 3,
        pollIntervalMs: 1,
        clock: advancingClock(),
        fallbackStatus: () => Promise.resolve("idle"),
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      }),
    ).rejects.toMatchObject({ status: "timeout" });
    expect(polls).toBeGreaterThan(0);
  });

  it("treats composeStatus idle as success after progress", async () => {
    const client = dummyClient();
    let status = "running";
    const result = await waitForNewDeployment({
      client,
      previousIds: new Set(["dep_old"]),
      list: () => Promise.resolve([{ deploymentId: "dep_old", status: "done" }]),
      timeoutMs: 10,
      pollIntervalMs: 1,
      clock: advancingClock(),
      fallbackStatus: () => {
        const current = status;
        status = "idle";
        return Promise.resolve(current);
      },
      fallbackSuccess: ["done", "idle"],
      fallbackFailure: ["error"],
    });
    expect(result.status).toBe("idle");
    expect(result.deploymentId).toBe("");
  });

  it("does not fail a new deploy on a stale pre-deploy error that later becomes running then done", async () => {
    const client = dummyClient();
    const statuses = ["error", "running", "done"];
    let index = 0;
    const result = await waitForNewDeployment({
      client,
      previousIds: new Set(["dep_old"]),
      list: () => Promise.resolve([{ deploymentId: "dep_old", status: "error" }]),
      timeoutMs: 10,
      pollIntervalMs: 1,
      clock: advancingClock(),
      fallbackStatus: () => {
        const current = statuses[Math.min(index, statuses.length - 1)] ?? "done";
        index += 1;
        return Promise.resolve(current);
      },
      fallbackSuccess: ["done", "idle"],
      fallbackFailure: ["error"],
    });
    expect(result.status).toBe("done");
    expect(index).toBeGreaterThanOrEqual(3);
  });

  it("fails after a stale pre-deploy error once the new deploy has run and then errors", async () => {
    const client = dummyClient();
    const statuses = ["error", "running", "error"];
    let index = 0;
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => Promise.resolve([{ deploymentId: "dep_old", status: "error" }]),
        timeoutMs: 10,
        pollIntervalMs: 1,
        clock: advancingClock(),
        fallbackStatus: () => {
          const current = statuses[Math.min(index, statuses.length - 1)] ?? "error";
          index += 1;
          return Promise.resolve(current);
        },
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      }),
    ).rejects.toMatchObject({ status: "failed" });
    expect(index).toBeGreaterThanOrEqual(3);
  });

  it("treats a genuine fallback error as failure after running", async () => {
    const client = dummyClient();
    const statuses = ["running", "error"];
    let index = 0;
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => Promise.resolve([{ deploymentId: "dep_old", status: "done" }]),
        timeoutMs: 10,
        pollIntervalMs: 1,
        clock: advancingClock(),
        fallbackStatus: () => {
          const current = statuses[Math.min(index, statuses.length - 1)] ?? "error";
          index += 1;
          return Promise.resolve(current);
        },
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      }),
    ).rejects.toMatchObject({ status: "failed" });
  });

  it("treats composeStatus error as failure after progress", async () => {
    const client = dummyClient();
    let status = "running";
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => Promise.resolve([{ deploymentId: "dep_old", status: "done" }]),
        timeoutMs: 10,
        pollIntervalMs: 1,
        clock: advancingClock(),
        fallbackStatus: () => {
          const current = status;
          status = "error";
          return Promise.resolve(current);
        },
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      }),
    ).rejects.toMatchObject({ status: "failed" });
  });

  it("retries transient poll errors until a new deployment appears", async () => {
    const client = dummyClient();
    let polls = 0;
    const result = await waitForNewDeployment({
      client,
      previousIds: new Set(["dep_old"]),
      list: () => {
        polls += 1;
        if (polls === 1) {
          return Promise.reject(new HttpError("deployment.allByCompose", 404, "Services not found"));
        }
        if (polls === 2) {
          return Promise.reject(new HttpError("deployment.allByCompose", 500, "Remote command failed"));
        }
        if (polls === 3) {
          return Promise.reject(new HttpError("deployment.allByCompose", 400, "SSH connection failed"));
        }
        if (polls === 4) {
          return Promise.reject(new Error("deployment.allByCompose network error: fetch failed"));
        }
        return Promise.resolve([
          { deploymentId: "dep_old", status: "done" },
          { deploymentId: "dep_new", status: "done", createdAt: "2026-01-02T00:00:00.000Z" },
        ]);
      },
      timeoutMs: 20,
      pollIntervalMs: 1,
      clock: advancingClock(),
    });
    expect(result.deploymentId).toBe("dep_new");
  });

  it("fails fast on 401 and 403 poll errors", async () => {
    const client = dummyClient();
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => Promise.reject(new HttpError("deployment.allByCompose", 401, "unauthorized")),
        timeoutMs: 20,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ httpStatus: 401 });
    await expect(
      waitForNewDeployment({
        client,
        previousIds: new Set(["dep_old"]),
        list: () => Promise.reject(new HttpError("deployment.allByCompose", 403, "forbidden")),
        timeoutMs: 20,
        pollIntervalMs: 1,
        clock: advancingClock(),
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });
  });
});

function dummyClient(): DokployClient {
  return new DokployClient({
    baseUrl: "https://dokploy.example.com",
    apiKey: "k",
    requestTimeoutMs: 1000,
    retries: 0,
    allowInsecureHttp: false,
    fetchImpl: vi.fn<typeof fetch>(),
  });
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
