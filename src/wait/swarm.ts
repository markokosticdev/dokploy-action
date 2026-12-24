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

const SWARM_TASK_NAME = /^(.+)\.(\d+)\.([A-Za-z0-9_-]+)$/;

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
    const scoped = filterServices(last, desired, options.appName);
    const evaluation = evaluateRollout(scoped, options.previous, desired, options.appName);
    if (evaluation.rolledBack) {
      throw new ActionError(evaluation.reason ?? "Swarm rollout rolled back", "rolled-back", scoped);
    }
    if (evaluation.stable) {
      if (options.expectedImage) {
        const inspected = await assertExpectedImage(
          options.client,
          options.expectedImage,
          options.appName,
          options.serverId,
          desired,
        );
        if (!inspected) {
          stableSince = undefined;
          await options.clock.sleep(options.pollIntervalMs);
          continue;
        }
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

export function parseSwarmServiceName(value: string | undefined, appName?: string): string {
  if (!value) {
    return "";
  }
  const taskMatch = SWARM_TASK_NAME.exec(value);
  const stackService = taskMatch?.[1] ?? value;
  if (appName) {
    const prefix = `${appName}_`;
    if (stackService.startsWith(prefix) && stackService.length > prefix.length) {
      return stackService.slice(prefix.length);
    }
  }
  if (taskMatch) {
    const separator = stackService.lastIndexOf("_");
    if (separator > 0 && separator < stackService.length - 1) {
      return stackService.slice(separator + 1);
    }
  }
  return stackService;
}

export function evaluateRollout(
  current: ContainerRecord[],
  previous: SwarmSnapshot,
  desired: DesiredService[] = [],
  appName?: string,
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

  const services = desired.length > 0 ? desired : inferServices(current, appName);
  for (const service of services) {
    const tasks = current.filter((item) => swarmServiceName(item, appName) === service.name);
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
  expectedImage: string,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
): Promise<boolean> {
  const dockerContainers = filterServices(
    await client.listMatchingContainers(appName, "stack", serverId),
    desired,
    appName,
  ).filter(isDockerRunning);

  if (dockerContainers.length === 0) {
    return false;
  }

  for (const container of dockerContainers) {
    const containerId = dockerContainerId(container);
    if (!containerId) {
      throw new ActionError(
        "Unable to inspect Swarm images: running container is missing a Docker container id",
        "rolled-back",
        container,
      );
    }
    let config: Record<string, unknown>;
    try {
      config = await client.getContainerConfig(containerId, serverId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ActionError(
        `Unable to inspect container ${containerId}: ${message}`,
        "rolled-back",
        container,
      );
    }
    const image = extractImage(config);
    const digest = extractDigest(config);
    if (!image && !digest) {
      throw new ActionError(
        `Container ${containerId} inspect did not return an image`,
        "rolled-back",
        config,
      );
    }
    if (!imageMatches(image, expectedImage, digest)) {
      throw new ActionError(
        `Container ${containerId} image ${image ?? digest ?? "unknown"} does not match ${expectedImage}`,
        "rolled-back",
      );
    }
  }
  return true;
}

function dockerContainerId(container: ContainerRecord): string | undefined {
  const explicit = stringField(container, "containerId", "ContainerId", "Id", "ID");
  if (explicit && explicit !== container.taskId) {
    return explicit;
  }
  if (container.containerId && container.containerId !== container.taskId) {
    return container.containerId;
  }
  return container.containerId || undefined;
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
  const direct = stringField(config, "digest", "Digest", "imageDigest", "ImageID");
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
  if (!actual && !digest) {
    return false;
  }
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

function isDockerRunning(container: ContainerRecord): boolean {
  if (isRunning(container)) {
    return true;
  }
  return (container.state ?? "").toLowerCase() === "running";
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

export function swarmServiceName(container: ContainerRecord, appName?: string): string {
  const candidates = [container.serviceName, container.name];
  for (const candidate of candidates) {
    const parsed = parseSwarmServiceName(candidate, appName);
    if (parsed) {
      return parsed;
    }
  }
  return "";
}

function filterServices(
  containers: ContainerRecord[],
  desired: DesiredService[],
  appName?: string,
): ContainerRecord[] {
  if (desired.length === 0) {
    return containers;
  }
  const names = new Set(desired.map((item) => item.name));
  return containers.filter((item) => names.has(swarmServiceName(item, appName)));
}

function inferServices(containers: ContainerRecord[], appName?: string): DesiredService[] {
  const names = [...new Set(containers.map((item) => swarmServiceName(item, appName)).filter(Boolean))];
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
