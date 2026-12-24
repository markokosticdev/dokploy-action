import { describe, expect, it } from "vitest";
import { evaluateRollout, imageMatches } from "../../src/wait/swarm.js";
import type { ContainerRecord } from "../../src/types.js";

function container(partial: Partial<ContainerRecord> & { containerId: string }): ContainerRecord {
  return partial;
}

describe("swarm rollout evaluation", () => {
  it("treats running tasks as stable", () => {
    const result = evaluateRollout(
      [container({ containerId: "new", state: "running", image: "ghcr.io/acme/web:2" })],
      { containers: [container({ containerId: "old", state: "running" })], taskIds: ["old"] },
      "ghcr.io/acme/web:2",
    );
    expect(result.stable).toBe(true);
    expect(result.rolledBack).toBe(false);
  });

  it("detects a rollback when previous tasks return after failures", () => {
    const result = evaluateRollout(
      [
        container({ containerId: "old", state: "running" }),
        container({ containerId: "new", state: "failed" }),
      ],
      { containers: [container({ containerId: "old", state: "running" })], taskIds: ["old"] },
    );
    expect(result.rolledBack).toBe(true);
  });

  it("matches image tags and digest suffixes", () => {
    expect(imageMatches("ghcr.io/acme/web:2", "ghcr.io/acme/web:2")).toBe(true);
    expect(imageMatches("ghcr.io/acme/web:2", "web:2")).toBe(true);
  });
});
