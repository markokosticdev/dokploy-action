import type { DokployClient } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { Clock, ContainerRecord } from "../types.js";
import { isRecord, stringField } from "../util/json.js";

export interface SwarmSnapshot {
  containers: ContainerRecord[];
  taskIds: string[];
}

export async function snapshotSwarm(
  client: DokployClient,
  appName: string,
  serverId?: string,
): Promise<SwarmSnapshot> {
  const containers = await listRolloutContainers(client, appName, serverId);
  return {
    containers,
    taskIds: containers.map(taskKey).filter((value) => value.length > 0),
  };
}

export async function waitForSwarmRollout(options: {
  client: DokployClient;
  appName: string;
  serverId?: string;
  previous: SwarmSnapshot;
  expectedImage?: string;
  stableSeconds: number;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
}): Promise<ContainerRecord[]> {
  const deadline = options.clock.now() + options.timeoutMs;
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];

  while (options.clock.now() <= deadline) {
    last = await listRolloutContainers(options.client, options.appName, options.serverId);
    const evaluation = evaluateRollout(last, options.previous, options.expectedImage);
    if (evaluation.rolledBack) {
      throw new ActionError(evaluation.reason ?? "Swarm rollout rolled back", "rolled-back", last);
    }
    if (evaluation.stable) {
      if (options.expectedImage) {
        await assertExpectedImage(options.client, last, options.expectedImage, options.serverId);
      }
      stableSince ??= options.clock.now();
      if (options.clock.now() - stableSince >= options.stableSeconds * 1000) {
        return last;
      }
    } else {
      stableSince = undefined;
    }
    await options.clock.sleep(options.pollIntervalMs);
  }

  throw new ActionError("Timed out waiting for Swarm rollout", "timeout", last);
}

export async function listRolloutContainers(
  client: DokployClient,
  appName: string,
  serverId?: string,
): Promise<ContainerRecord[]> {
  const stack = await client.listStackContainers(appName, serverId);
  if (stack.length > 0) {
    return stack;
  }
  return client.listMatchingContainers(appName, "stack", serverId);
}

export function evaluateRollout(
  current: ContainerRecord[],
  previous: SwarmSnapshot,
  expectedImage?: string,
): { stable: boolean; rolledBack: boolean; reason?: string } {
  if (current.length === 0) {
    return { stable: false, rolledBack: false };
  }

  const running = current.filter(isRunning);
  const failed = current.filter(isFailed);
  if (failed.length > 0 && running.length === 0) {
    return { stable: false, rolledBack: true, reason: "All Swarm tasks failed" };
  }

  const previousRunning = new Set(previous.taskIds);
  const previousRestored =
    previous.taskIds.length > 0 &&
    previous.taskIds.every((id) => current.some((item) => taskKey(item) === id && isRunning(item)));
  const failedNewTasks = failed.some((item) => !previousRunning.has(taskKey(item)));
  if (previousRestored && failedNewTasks) {
    return { stable: false, rolledBack: true, reason: "Previous Swarm tasks were restored after a failed rollout" };
  }

  if (expectedImage) {
    const mismatched = running.filter((item) => item.image && !imageMatches(item.image, expectedImage));
    if (mismatched.length > 0 && running.length > 0 && mismatched.length === running.length) {
      const previousImages = previous.containers.map((item) => item.image).filter(Boolean);
      if (previousImages.some((image) => image && imageMatches(image, mismatched[0]?.image ?? ""))) {
        return {
          stable: false,
          rolledBack: true,
          reason: `Running image does not match expected-image ${expectedImage}`,
        };
      }
    }
  }

  const stable = running.length > 0 && running.length === current.filter((item) => !isShutdown(item)).length && failed.length === 0;
  return { stable, rolledBack: false };
}

async function assertExpectedImage(
  client: DokployClient,
  containers: ContainerRecord[],
  expectedImage: string,
  serverId?: string,
): Promise<void> {
  for (const container of containers.filter(isRunning)) {
    let image = container.image;
    if (container.containerId) {
      try {
        const config = await client.getContainerConfig(container.containerId, serverId);
        image = extractImage(config) ?? image;
      } catch {
        // Fall back to the list image when inspect is unavailable.
      }
    }
    if (!image || !imageMatches(image, expectedImage)) {
      throw new ActionError(
        `Container ${container.containerId || container.name || "unknown"} image ${image ?? "unknown"} does not match ${expectedImage}`,
        "rolled-back",
      );
    }
  }
}

function extractImage(config: Record<string, unknown>): string | undefined {
  const direct = stringField(config, "image", "Image");
  if (direct) {
    return direct;
  }
  if (isRecord(config.Config)) {
    return stringField(config.Config, "Image", "image");
  }
  if (isRecord(config.config)) {
    return stringField(config.config, "Image", "image");
  }
  return undefined;
}

function isRunning(container: ContainerRecord): boolean {
  const state = `${container.state ?? ""} ${container.status ?? ""} ${container.currentState ?? ""}`.toLowerCase();
  return state.includes("running") || state.includes("ready");
}

function isFailed(container: ContainerRecord): boolean {
  const state = `${container.state ?? ""} ${container.status ?? ""} ${container.currentState ?? ""}`.toLowerCase();
  return state.includes("failed") || state.includes("rejected") || state.includes("error");
}

function isShutdown(container: ContainerRecord): boolean {
  const state = `${container.state ?? ""} ${container.status ?? ""} ${container.currentState ?? ""}`.toLowerCase();
  return state.includes("shutdown") || state.includes("complete") || state.includes("exited");
}

function taskKey(container: ContainerRecord): string {
  return container.taskId || container.containerId || container.name || "";
}

export function imageMatches(actual: string, expected: string): boolean {
  return actual === expected || actual.endsWith(`/${expected}`) || actual.includes(expected);
}
