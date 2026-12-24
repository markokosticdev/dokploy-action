import type { DokployClient } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { Clock, ContainerRecord } from "../types.js";
import { isRecord, numberField, stringField, unwrapPayload } from "../util/json.js";
import { parseList } from "../util/list.js";
import { isFailFastPollError, isTransientPollError, resolveDeadline } from "./poll.js";

export type RolloutVerification = "service" | "tasks";

export interface SwarmServiceSnapshot {
  name: string;
  versionIndex?: number;
  updateState?: string;
  image?: string;
  replicas?: number;
}

export interface SwarmSnapshot {
  containers: ContainerRecord[];
  taskIds: string[];
  services: SwarmServiceSnapshot[];
  snapshotFailed?: boolean;
}

export interface DesiredService {
  name: string;
  replicas?: number;
}

export interface SwarmWaitLogger {
  warning(message: string): void;
}

interface ServiceInspect {
  name: string;
  versionIndex?: number;
  updateState?: string;
  image?: string;
  replicas?: number;
}

interface ServiceProgress {
  sawUpdating: boolean;
  sawStateChange: boolean;
  sawVersionChange: boolean;
  sawImageChange: boolean;
  baselineVersion?: number;
  baselineImage?: string;
  baselineState?: string;
}

const SWARM_TASK_NAME = /^(.+)\.(\d+)\.([A-Za-z0-9_-]+)$/;
const IN_PROGRESS_STATES = new Set(["updating", "rollback_started"]);
const FAILURE_STATES = new Set(["paused", "rollback_completed", "rollback_paused"]);

export async function snapshotSwarm(
  client: DokployClient,
  appName: string,
  serverId?: string,
  options?: {
    swarmServices?: string;
    verification?: RolloutVerification;
    log?: SwarmWaitLogger;
  },
): Promise<SwarmSnapshot> {
  const attempts = 3;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const containers = await listRolloutContainers(client, appName, serverId);
      const desired = parseSwarmServices(options?.swarmServices);
      const services =
        (options?.verification ?? "service") === "service"
          ? await snapshotServices(client, appName, serverId, desired, containers)
          : [];
      return {
        containers,
        taskIds: containers.map(taskKey).filter((value) => value.length > 0),
        services,
      };
    } catch (error) {
      lastError = error;
      if (isFailFastPollError(error) || !isTransientPollError(error) || attempt === attempts - 1) {
        break;
      }
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  options?.log?.warning(`Swarm pre-deploy snapshot failed: ${message}`);
  return { containers: [], taskIds: [], services: [], snapshotFailed: true };
}

export async function waitForSwarmRollout(options: {
  client: DokployClient;
  appName: string;
  serverId?: string;
  previous: SwarmSnapshot;
  expectedImage?: string;
  expectedImageServices?: string;
  swarmServices?: string;
  verification?: RolloutVerification;
  requireProgress?: boolean;
  stableSeconds: number;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  deadline?: number;
}): Promise<ContainerRecord[]> {
  const verification = options.verification ?? "service";
  switch (verification) {
    case "service":
      return waitForServiceRollout(options);
    case "tasks":
      return waitForTaskRollout(options);
    default: {
      const exhaustive: never = verification;
      throw new ActionError(`Unsupported rollout verification: ${String(exhaustive)}`);
    }
  }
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

export function parseExpectedImageServices(
  value: string | undefined,
  swarmServices: DesiredService[],
): string[] | undefined {
  const selected = parseList(value);
  if (selected.length === 0) {
    return undefined;
  }
  if (swarmServices.length > 0) {
    const allowed = new Set(swarmServices.map((item) => item.name));
    for (const name of selected) {
      if (!allowed.has(name)) {
        throw new ActionError(`expected-image-services entry ${name} is not in swarm-services`);
      }
    }
  }
  return selected;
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

export function imageMatches(actual: string | undefined, expected: string): boolean {
  if (!actual || isImageId(actual)) {
    return false;
  }
  const expectedDigest = digestOf(expected);
  if (expectedDigest) {
    return digestOf(actual) === expectedDigest;
  }
  if (actual === expected) {
    return true;
  }
  return stripDigest(actual) === expected;
}

export function extractContainerImage(config: Record<string, unknown>): string | undefined {
  if (isRecord(config.Config)) {
    const nested = stringField(config.Config, "Image", "image");
    if (nested && !isImageId(nested)) {
      return nested;
    }
  }
  if (isRecord(config.config)) {
    const nested = stringField(config.config, "Image", "image");
    if (nested && !isImageId(nested)) {
      return nested;
    }
  }
  const direct = stringField(config, "image");
  if (direct && !isImageId(direct)) {
    return direct;
  }
  return undefined;
}

export function extractServiceImage(inspect: Record<string, unknown>): string | undefined {
  const spec = isRecord(inspect.Spec) ? inspect.Spec : isRecord(inspect.spec) ? inspect.spec : undefined;
  if (!spec) {
    return undefined;
  }
  const taskTemplate = isRecord(spec.TaskTemplate)
    ? spec.TaskTemplate
    : isRecord(spec.taskTemplate)
      ? spec.taskTemplate
      : undefined;
  if (!taskTemplate) {
    return undefined;
  }
  const containerSpec = isRecord(taskTemplate.ContainerSpec)
    ? taskTemplate.ContainerSpec
    : isRecord(taskTemplate.containerSpec)
      ? taskTemplate.containerSpec
      : undefined;
  if (!containerSpec) {
    return undefined;
  }
  const image = stringField(containerSpec, "Image", "image");
  return image && !isImageId(image) ? image : undefined;
}

async function waitForServiceRollout(options: {
  client: DokployClient;
  appName: string;
  serverId?: string;
  previous: SwarmSnapshot;
  expectedImage?: string;
  expectedImageServices?: string;
  swarmServices?: string;
  requireProgress?: boolean;
  stableSeconds: number;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  deadline?: number;
}): Promise<ContainerRecord[]> {
  const deadline = resolveDeadline(options.clock, options.timeoutMs, options.deadline);
  const desired = parseSwarmServices(options.swarmServices);
  const imageServices = parseExpectedImageServices(options.expectedImageServices, desired);
  const previousByName = new Map(options.previous.services.map((item) => [item.name, item]));
  const progress = new Map<string, ServiceProgress>();
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];
  let lastMismatch: string | undefined;

  while (options.clock.now() <= deadline) {
    try {
      last = await listRolloutContainers(options.client, options.appName, options.serverId);
      const services = resolveDesiredServices(desired, last, options.appName);
      if (services.length === 0) {
        stableSince = undefined;
        await options.clock.sleep(options.pollIntervalMs);
        continue;
      }

      let allStable = true;
      lastMismatch = undefined;
      for (const service of services) {
        const inspect = await inspectService(options.client, options.appName, service.name, options.serverId);
        if (!inspect) {
          allStable = false;
          continue;
        }
        const state = (inspect.updateState ?? "").toLowerCase();
        const tracker = progress.get(service.name) ?? {
          sawUpdating: false,
          sawStateChange: false,
          sawVersionChange: false,
          sawImageChange: false,
        };
        const snapshot = previousByName.get(service.name);
        if (IN_PROGRESS_STATES.has(state)) {
          tracker.sawUpdating = true;
        }
        if (snapshot) {
          if (snapshot.updateState !== undefined && inspect.updateState !== snapshot.updateState) {
            tracker.sawStateChange = true;
          }
          if (
            snapshot.versionIndex !== undefined &&
            inspect.versionIndex !== undefined &&
            inspect.versionIndex !== snapshot.versionIndex
          ) {
            tracker.sawVersionChange = true;
          }
          if (snapshot.image && inspect.image && inspect.image !== snapshot.image) {
            tracker.sawImageChange = true;
          }
        } else if (options.previous.snapshotFailed || hadRunningTasks(options.previous, service.name, options.appName)) {
          observeBaselineProgress(tracker, inspect, state);
        }
        progress.set(service.name, tracker);

        const updateStarted =
          tracker.sawUpdating || tracker.sawStateChange || tracker.sawVersionChange || tracker.sawImageChange;
        const staleUnchanged =
          snapshot !== undefined &&
          snapshot.versionIndex === inspect.versionIndex &&
          (snapshot.updateState ?? "") === (inspect.updateState ?? "");

        if (FAILURE_STATES.has(state)) {
          if (!updateStarted || staleUnchanged) {
            allStable = false;
            continue;
          }
          throw new ActionError(
            `Swarm service ${service.name} update ${state}`,
            "rolled-back",
            inspect,
          );
        }

        if (IN_PROGRESS_STATES.has(state) || (state !== "" && state !== "completed")) {
          allStable = false;
          continue;
        }

        const replicas = service.replicas ?? inspect.replicas;
        const running = last.filter(
          (item) => swarmServiceName(item, options.appName) === service.name && isRunning(item),
        );
        if (replicas !== undefined && replicas > 0 && running.length !== replicas) {
          allStable = false;
          continue;
        }
        if (running.length === 0) {
          allStable = false;
          continue;
        }

        const checkImage =
          Boolean(options.expectedImage) &&
          (imageServices === undefined || imageServices.includes(service.name));
        if (checkImage && options.expectedImage) {
          if (!inspect.image || !imageMatches(inspect.image, options.expectedImage)) {
            allStable = false;
            lastMismatch = `Service ${service.name} image ${inspect.image ?? "unknown"} does not match ${options.expectedImage}`;
            continue;
          }
        }

        const requireProgress = options.requireProgress ?? true;
        const firstDeploy =
          !options.previous.snapshotFailed &&
          snapshot === undefined &&
          !hadRunningTasks(options.previous, service.name, options.appName);
        if (
          requireProgress &&
          !hasObservedProgress(
            tracker,
            inspect,
            options.expectedImage,
            checkImage,
            firstDeploy,
            Boolean(options.previous.snapshotFailed),
          )
        ) {
          allStable = false;
          continue;
        }
      }

      if (allStable) {
        stableSince ??= options.clock.now();
        if (options.clock.now() - stableSince >= options.stableSeconds * 1000) {
          return filterServices(last, services, options.appName);
        }
      } else {
        stableSince = undefined;
      }
    } catch (error) {
      if (error instanceof ActionError && error.status === "rolled-back") {
        throw error;
      }
      if (isFailFastPollError(error) || !isTransientPollError(error)) {
        throw error;
      }
      stableSince = undefined;
    }
    await options.clock.sleep(options.pollIntervalMs);
  }

  if (lastMismatch) {
    throw new ActionError(lastMismatch, "timeout", last);
  }
  throw new ActionError("Timed out waiting for Swarm rollout", "timeout", last);
}

async function waitForTaskRollout(options: {
  client: DokployClient;
  appName: string;
  serverId?: string;
  previous: SwarmSnapshot;
  expectedImage?: string;
  expectedImageServices?: string;
  swarmServices?: string;
  stableSeconds: number;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  deadline?: number;
}): Promise<ContainerRecord[]> {
  const deadline = resolveDeadline(options.clock, options.timeoutMs, options.deadline);
  const desired = parseSwarmServices(options.swarmServices);
  const imageServices = parseExpectedImageServices(options.expectedImageServices, desired);
  const imageDesired =
    imageServices === undefined
      ? desired
      : imageServices.map((name) => desired.find((item) => item.name === name) ?? { name });
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];
  let lastMismatch: string | undefined;

  while (options.clock.now() <= deadline) {
    try {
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
            imageDesired.length > 0 ? imageDesired : desired,
          );
          if (!inspected.ready) {
            stableSince = undefined;
            lastMismatch = inspected.reason;
            await options.clock.sleep(options.pollIntervalMs);
            continue;
          }
        }
        lastMismatch = undefined;
        stableSince ??= options.clock.now();
        if (options.clock.now() - stableSince >= options.stableSeconds * 1000) {
          return scoped;
        }
      } else {
        stableSince = undefined;
      }
    } catch (error) {
      if (error instanceof ActionError && error.status === "rolled-back") {
        throw error;
      }
      if (isFailFastPollError(error) || !isTransientPollError(error)) {
        throw error;
      }
      stableSince = undefined;
    }
    await options.clock.sleep(options.pollIntervalMs);
  }

  if (lastMismatch) {
    throw new ActionError(lastMismatch, "timeout", last);
  }
  throw new ActionError("Timed out waiting for Swarm rollout", "timeout", last);
}

async function snapshotServices(
  client: DokployClient,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
  containers: ContainerRecord[],
): Promise<SwarmServiceSnapshot[]> {
  const services = resolveDesiredServices(desired, containers, appName);
  const snapshots: SwarmServiceSnapshot[] = [];
  for (const service of services) {
    const inspect = await inspectServiceWithRetry(client, appName, service.name, serverId);
    if (!inspect) {
      continue;
    }
    snapshots.push({
      name: service.name,
      versionIndex: inspect.versionIndex,
      updateState: inspect.updateState,
      image: inspect.image,
      replicas: inspect.replicas,
    });
  }
  return snapshots;
}

async function inspectServiceWithRetry(
  client: DokployClient,
  appName: string,
  serviceName: string,
  serverId?: string,
): Promise<ServiceInspect | undefined> {
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const inspect = await inspectService(client, appName, serviceName, serverId);
    if (inspect) {
      return inspect;
    }
  }
  return undefined;
}

async function inspectService(
  client: DokployClient,
  appName: string,
  serviceName: string,
  serverId?: string,
): Promise<ServiceInspect | undefined> {
  const target = swarmServiceTarget(appName, serviceName);
  try {
    const payload = unwrapPayload(await client.getInspect(target, serverId));
    const record = Array.isArray(payload) ? payload.find(isRecord) : isRecord(payload) ? payload : undefined;
    if (!record) {
      return undefined;
    }
    if (!isSwarmServiceInspect(record)) {
      return undefined;
    }
    return {
      name: serviceName,
      versionIndex: extractVersionIndex(record),
      updateState: extractUpdateState(record),
      image: extractServiceImage(record),
      replicas: extractReplicas(record),
    };
  } catch (error) {
    if (isFailFastPollError(error)) {
      throw error;
    }
    if (isTransientPollError(error) || isMissingInspect(error)) {
      return undefined;
    }
    throw error;
  }
}

async function assertExpectedImage(
  client: DokployClient,
  expectedImage: string,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
): Promise<{ ready: boolean; reason?: string }> {
  const dockerContainers = filterServices(
    await client.listMatchingContainers(appName, "stack", serverId),
    desired,
    appName,
  ).filter(isDockerRunning);

  if (dockerContainers.length === 0) {
    return { ready: false };
  }

  for (const container of dockerContainers) {
    const containerId = dockerContainerId(container);
    if (!containerId) {
      return { ready: false, reason: "Unable to inspect Swarm images: running container is missing a Docker container id" };
    }
    let config: Record<string, unknown>;
    try {
      config = await client.getContainerConfig(containerId, serverId);
    } catch (error) {
      if (isFailFastPollError(error)) {
        throw error;
      }
      if (isTransientPollError(error) || isMissingInspect(error)) {
        return { ready: false };
      }
      throw error;
    }
    const image = extractContainerImage(config);
    if (!image) {
      return { ready: false, reason: `Container ${containerId} inspect did not return Config.Image` };
    }
    if (!imageMatches(image, expectedImage)) {
      return {
        ready: false,
        reason: `Container ${containerId} image ${image} does not match ${expectedImage}`,
      };
    }
  }
  return { ready: true };
}

function hasObservedProgress(
  tracker: ServiceProgress,
  inspect: ServiceInspect,
  expectedImage: string | undefined,
  checkImage: boolean,
  firstDeploy: boolean,
  snapshotFailed: boolean,
): boolean {
  if (firstDeploy) {
    return true;
  }
  if (tracker.sawVersionChange || tracker.sawUpdating || tracker.sawImageChange || tracker.sawStateChange) {
    return true;
  }
  if (snapshotFailed && ((inspect.updateState ?? "completed").toLowerCase() === "completed" || !inspect.updateState)) {
    return true;
  }
  if (
    checkImage &&
    expectedImage &&
    digestOf(expectedImage) &&
    inspect.image &&
    imageMatches(inspect.image, expectedImage)
  ) {
    return (inspect.updateState ?? "completed").toLowerCase() === "completed" || !inspect.updateState;
  }
  return false;
}

function resolveDesiredServices(
  desired: DesiredService[],
  containers: ContainerRecord[],
  appName: string,
): DesiredService[] {
  if (desired.length > 0) {
    return desired;
  }
  return inferServices(containers, appName).filter((item) => item.name.length > 0);
}

function swarmServiceTarget(appName: string, serviceName: string): string {
  if (serviceName.startsWith(`${appName}_`)) {
    return serviceName;
  }
  return `${appName}_${serviceName}`;
}

function observeBaselineProgress(tracker: ServiceProgress, inspect: ServiceInspect, state: string): void {
  const completed = state === "" || state === "completed";
  if (!completed) {
    if (tracker.baselineVersion === undefined && inspect.versionIndex !== undefined) {
      tracker.baselineVersion = inspect.versionIndex;
    }
    if (tracker.baselineImage === undefined && inspect.image) {
      tracker.baselineImage = inspect.image;
    }
    if (tracker.baselineState === undefined) {
      tracker.baselineState = state;
    }
  }
  if (
    tracker.baselineVersion !== undefined &&
    inspect.versionIndex !== undefined &&
    inspect.versionIndex !== tracker.baselineVersion
  ) {
    tracker.sawVersionChange = true;
  }
  if (tracker.baselineImage && inspect.image && inspect.image !== tracker.baselineImage) {
    tracker.sawImageChange = true;
  }
  if (tracker.baselineState !== undefined && state !== tracker.baselineState) {
    tracker.sawStateChange = true;
  }
}

function hadRunningTasks(previous: SwarmSnapshot, serviceName: string, appName: string): boolean {
  return previous.containers.some(
    (item) => swarmServiceName(item, appName) === serviceName && isRunning(item),
  );
}

function isSwarmServiceInspect(record: Record<string, unknown>): boolean {
  return (
    isRecord(record.Spec) ||
    isRecord(record.spec) ||
    record.UpdateStatus !== undefined ||
    record.updateStatus !== undefined ||
    isRecord(record.Version) ||
    isRecord(record.version)
  );
}

function extractVersionIndex(record: Record<string, unknown>): number | undefined {
  if (isRecord(record.Version)) {
    return numberField(record.Version, "Index", "index");
  }
  if (isRecord(record.version)) {
    return numberField(record.version, "Index", "index");
  }
  return undefined;
}

function extractUpdateState(record: Record<string, unknown>): string | undefined {
  if (isRecord(record.UpdateStatus)) {
    return stringField(record.UpdateStatus, "State", "state");
  }
  if (isRecord(record.updateStatus)) {
    return stringField(record.updateStatus, "State", "state");
  }
  return undefined;
}

function extractReplicas(record: Record<string, unknown>): number | undefined {
  const spec = isRecord(record.Spec) ? record.Spec : isRecord(record.spec) ? record.spec : undefined;
  if (!spec) {
    return undefined;
  }
  const mode = isRecord(spec.Mode) ? spec.Mode : isRecord(spec.mode) ? spec.mode : undefined;
  if (!mode) {
    return undefined;
  }
  const replicated = isRecord(mode.Replicated)
    ? mode.Replicated
    : isRecord(mode.replicated)
      ? mode.replicated
      : undefined;
  if (!replicated) {
    return undefined;
  }
  return numberField(replicated, "Replicas", "replicas");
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

function digestOf(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const index = value.indexOf("sha256:");
  return index >= 0 ? value.slice(index) : undefined;
}

function stripDigest(value: string): string {
  const index = value.indexOf("@sha256:");
  return index >= 0 ? value.slice(0, index) : value;
}

function isImageId(value: string): boolean {
  return value.startsWith("sha256:") || /^[a-f0-9]{64}$/i.test(value);
}

function isMissingInspect(error: unknown): boolean {
  if (error instanceof ActionError) {
    return error.message.toLowerCase().includes("unexpected") || error.message.toLowerCase().includes("not found");
  }
  return false;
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
