import type { DokployClient } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { Clock, ContainerRecord } from "../types.js";
import { isRecord, stringField } from "../util/json.js";
import { parseList } from "../util/list.js";

export interface SwarmSnapshot {
  containers: ContainerRecord[];
  taskIds: string[];
}

export interface DesiredService {
  name: string;
  replicas?: number;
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
  swarmServices?: string;
  stableSeconds: number;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
}): Promise<ContainerRecord[]> {
  const deadline = options.clock.now() + options.timeoutMs;
  const desired = parseSwarmServices(options.swarmServices);
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];

  while (options.clock.now() <= deadline) {
    last = await listRolloutContainers(options.client, options.appName, options.serverId);
    const scoped = filterServices(last, desired);
    const evaluation = evaluateRollout(scoped, options.previous, desired);
    if (evaluation.rolledBack) {
      throw new ActionError(evaluation.reason ?? "Swarm rollout rolled back", "rolled-back", scoped);
    }
    if (evaluation.stable) {
      if (options.expectedImage) {
        await assertExpectedImage(options.client, scoped, options.expectedImage, options.serverId);
      }
      stableSince ??= options.clock.now();
      if (options.clock.now() - stableSince >= options.stableSeconds * 1000) {
        return scoped;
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

export function parseSwarmServices(value: string | undefined): DesiredService[] {
  return parseList(value).map((item) => {
    const [name, replicas] = item.split(":");
    return {
      name: name ?? item,
      replicas: replicas && Number.isInteger(Number(replicas)) ? Number(replicas) : undefined,
    };
  });
}

export function evaluateRollout(
  current: ContainerRecord[],
  previous: SwarmSnapshot,
  desired: DesiredService[] = [],
): { stable: boolean; rolledBack: boolean; reason?: string } {
  if (current.length === 0) {
    return { stable: false, rolledBack: false };
  }

  const previousIds = new Set(previous.taskIds);
  for (const task of current) {
    const isNew = previousIds.size === 0 || !previousIds.has(taskKey(task));
    if (!isNew) {
      continue;
    }
    if (isFailed(task) || isShutdownWithError(task) || mentionsRollback(task)) {
      return {
        stable: false,
        rolledBack: true,
        reason: `Swarm task ${taskKey(task)} failed or rolled back`,
      };
    }
  }

  const previousRestored =
    previous.taskIds.length > 0 &&
    previous.taskIds.every((id) => current.some((item) => taskKey(item) === id && isRunning(item)));
  const failedNewTasks = current.some((item) => !previousIds.has(taskKey(item)) && isFailed(item));
  if (previousRestored && failedNewTasks) {
    return { stable: false, rolledBack: true, reason: "Previous Swarm tasks were restored after a failed rollout" };
  }

  const services = desired.length > 0 ? desired : inferServices(current);
  for (const service of services) {
    const tasks = current.filter((item) => serviceNameOf(item) === service.name || services.length === 1);
    const running = tasks.filter(isRunning);
    const desiredCount = service.replicas ?? inferredDesired(tasks);
    if (desiredCount > 0 && running.length !== desiredCount) {
      return { stable: false, rolledBack: false };
    }
    if (running.length === 0) {
      return { stable: false, rolledBack: false };
    }
  }

  return { stable: true, rolledBack: false };
}

async function assertExpectedImage(
  client: DokployClient,
  containers: ContainerRecord[],
  expectedImage: string,
  serverId?: string,
): Promise<void> {
  for (const container of containers.filter(isRunning)) {
    let image = container.image;
    let digest: string | undefined;
    if (container.containerId) {
      try {
        const config = await client.getContainerConfig(container.containerId, serverId);
        image = extractImage(config) ?? image;
        digest = extractDigest(config);
      } catch {
        // Fall back to the list image when inspect is unavailable.
      }
    }
    if (!imageMatches(image, expectedImage, digest)) {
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

function extractDigest(config: Record<string, unknown>): string | undefined {
  const direct = stringField(config, "digest", "Digest", "imageDigest", "ImageID", "Id");
  if (direct?.includes("sha256:")) {
    return direct.slice(direct.indexOf("sha256:"));
  }
  if (isRecord(config.Config)) {
    const nested = stringField(config.Config, "Image", "ImageID");
    if (nested?.includes("sha256:")) {
      return nested.slice(nested.indexOf("sha256:"));
    }
  }
  return undefined;
}

export function imageMatches(actual: string | undefined, expected: string, digest?: string): boolean {
  if (actual === expected) {
    return true;
  }
  const expectedDigest = digestOf(expected);
  const actualDigest = digestOf(actual) ?? digestOf(digest);
  return Boolean(expectedDigest && actualDigest && expectedDigest === actualDigest);
}

function digestOf(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const index = value.indexOf("sha256:");
  return index >= 0 ? value.slice(index) : undefined;
}

function isRunning(container: ContainerRecord): boolean {
  const state = container.currentState ?? "";
  return state.startsWith("Running");
}

function isFailed(container: ContainerRecord): boolean {
  const state = `${container.currentState ?? ""} ${container.state ?? ""}`.toLowerCase();
  return state.includes("failed") || state.includes("rejected");
}

function isShutdownWithError(container: ContainerRecord): boolean {
  const state = (container.currentState ?? container.state ?? "").toLowerCase();
  return state.includes("shutdown") && Boolean(taskError(container));
}

function mentionsRollback(container: ContainerRecord): boolean {
  return (taskError(container) ?? "").toLowerCase().includes("rollback");
}

function taskError(container: ContainerRecord): string | undefined {
  const value = container.error ?? container.Error ?? container.err;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function taskKey(container: ContainerRecord): string {
  return container.taskId || container.containerId || container.name || "";
}

function serviceNameOf(container: ContainerRecord): string {
  return container.serviceName || container.name || "";
}

function filterServices(containers: ContainerRecord[], desired: DesiredService[]): ContainerRecord[] {
  if (desired.length === 0) {
    return containers;
  }
  const names = new Set(desired.map((item) => item.name));
  return containers.filter((item) => {
    const service = serviceNameOf(item);
    return [...names].some((name) => service === name || service.endsWith(`_${name}`) || service.includes(name));
  });
}

function inferServices(containers: ContainerRecord[]): DesiredService[] {
  const names = [...new Set(containers.map(serviceNameOf).filter(Boolean))];
  if (names.length === 0) {
    return [{ name: "" }];
  }
  return names.map((name) => ({ name }));
}

function inferredDesired(tasks: ContainerRecord[]): number {
  const desiredRunning = tasks.filter((item) => (item.desiredState ?? "").toLowerCase().startsWith("running"));
  if (desiredRunning.length > 0) {
    return desiredRunning.length;
  }
  return tasks.filter((item) => !isShutdown(item)).length;
}

function isShutdown(container: ContainerRecord): boolean {
  const state = `${container.currentState ?? ""} ${container.state ?? ""}`.toLowerCase();
  return state.includes("shutdown") || state.includes("complete");
}
