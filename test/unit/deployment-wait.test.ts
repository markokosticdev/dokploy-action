import { describe, expect, it, vi } from "vitest";
import { DokployClient } from "../../src/client/dokploy.js";
import { waitForNewDeployment } from "../../src/wait/deployment.js";

describe("deployment wait", () => {
  it("does not treat a pre-trigger deployment as the new one", async () => {
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl: vi.fn<typeof fetch>(),
    });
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
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl: vi.fn<typeof fetch>(),
    });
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

  it("treats composeStatus error as failure after progress", async () => {
    const client = new DokployClient({
      baseUrl: "https://dokploy.example.com",
      apiKey: "k",
      requestTimeoutMs: 1000,
      retries: 0,
      allowInsecureHttp: false,
      fetchImpl: vi.fn<typeof fetch>(),
    });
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
});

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
