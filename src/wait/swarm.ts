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
  liveIds?: string[];
}

export interface SwarmSnapshot {
  containers: ContainerRecord[];
  taskIds: string[];
  liveIds?: string[];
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

export interface RolloutView {
  tasks: ContainerRecord[];
  live: ContainerRecord[];
  inspectable: ContainerRecord[];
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
  sawIdentityChange: boolean;
  baselineVersion?: number;
  baselineImage?: string;
  baselineState?: string;
  baselineIds?: string[];
}

type ImageCache = Map<string, string[]>;

const SWARM_SLOT_NAME = /^(.+)\.(\d+)(?:\.([A-Za-z0-9_-]+))?$/;
const IN_PROGRESS_STATES = new Set(["updating", "rollback_started"]);
const FAILURE_STATES = new Set(["paused", "rollback_completed", "rollback_paused"]);
const PLACEHOLDER_IDS = new Set(["", "No container id", "No container name"]);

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
      const desired = parseSwarmServices(options?.swarmServices);
      const view = await discoverRollout(client, appName, serverId, desired);
      const services =
        (options?.verification ?? "service") === "service"
          ? await snapshotServices(client, appName, serverId, desired, view)
          : [];
      return {
        containers: view.tasks,
        taskIds: view.tasks.map(taskKey).filter((value) => value.length > 0),
        liveIds: view.live.map(taskKey).filter((value) => value.length > 0),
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
  return { containers: [], taskIds: [], liveIds: [], services: [], snapshotFailed: true };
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
  swarmServices?: DesiredService[],
): Promise<ContainerRecord[]> {
  const view = await discoverRollout(client, appName, serverId, swarmServices ?? []);
  return view.live.length > 0 ? view.live : view.tasks;
}

export async function discoverRollout(
  client: DokployClient,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
): Promise<RolloutView> {
  const stack = tagSource(await client.listStackContainers(appName, serverId), "task");
  const matchStack = tagSource(await client.listMatchingContainers(appName, "stack", serverId), "container");
  const matchCompose =
    stack.length === 0 && matchStack.length === 0
      ? tagSource(await client.listMatchingContainers(appName, "docker-compose", serverId), "container")
      : [];
  const serviceTasks = tagSource(
    await listPrefixedServiceTasks(client, appName, serverId, desired, stack, matchStack),
    "task",
  );

  const history = stack.length > 0 ? stack : serviceTasks.length > 0 ? serviceTasks : [...matchStack, ...matchCompose];
  const tasks = uniqueContainers(history);
  const liveMatch = runningContainers(matchStack.length > 0 ? matchStack : matchCompose);
  const liveTasks = runningContainers(history);
  const live = liveMatch.length > 0 ? liveMatch : liveTasks;
  const inspectable = inspectableContainers(liveMatch);

  return { tasks, live, inspectable };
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
  const trimmed = value.replace(/^\//, "");
  const slotMatch = SWARM_SLOT_NAME.exec(trimmed);
  let stackService = slotMatch?.[1] ?? trimmed;
  if (appName) {
    stackService = stripAppPrefix(stackService, appName);
    if (!slotMatch) {
      stackService = stackService.replace(/[-_]\d+$/, "");
    }
  } else if (slotMatch) {
    const separator = Math.max(stackService.lastIndexOf("_"), stackService.lastIndexOf("-"));
    if (separator > 0 && separator < stackService.length - 1) {
      stackService = stackService.slice(separator + 1);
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
  const previousIds = new Set(previous.taskIds);
  for (const task of current) {
    const isNew = previousIds.size === 0 || !previousIds.has(taskKey(task));
    if (!isNew) {
      continue;
    }
    if (previous.snapshotFailed && isHistoricalShutdown(task) && !mentionsRollback(task)) {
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

  const live = current.filter(isLiveTask);
  if (live.length === 0) {
    return { stable: false, rolledBack: false };
  }

  const previousLiveIds = previousLiveIdsOf(previous);
  const previousRestored =
    previousLiveIds.length > 0 &&
    previousLiveIds.every((id) => current.some((item) => taskKey(item) === id && isRunning(item)));
  const failedNewTasks = current.some(
    (item) => !previousIds.has(taskKey(item)) && isFailed(item) && !isHistoricalShutdown(item),
  );
  if (previousRestored && failedNewTasks) {
    return { stable: false, rolledBack: true, reason: "Previous Swarm tasks were restored after a failed rollout" };
  }

  const services = desired.length > 0 ? desired : inferServices(live, appName);
  for (const service of services) {
    const tasks = live.filter((item) => swarmServiceName(item, appName) === service.name);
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

export function extractContainerImages(config: Record<string, unknown>): string[] {
  const images: string[] = [];
  const push = (value: string | undefined): void => {
    if (value && !isImageId(value) && !images.includes(value)) {
      images.push(value);
    }
  };
  if (isRecord(config.Config)) {
    push(stringField(config.Config, "Image", "image"));
  }
  if (isRecord(config.config)) {
    push(stringField(config.config, "Image", "image"));
  }
  push(stringField(config, "image"));
  const topImage = stringField(config, "Image");
  if (topImage && !isImageId(topImage)) {
    push(topImage);
  }
  for (const digest of stringList(config.RepoDigests ?? config.repoDigests)) {
    push(digest);
  }
  return images;
}

export function extractContainerImage(config: Record<string, unknown>): string | undefined {
  const images = extractContainerImages(config);
  return images.find((item) => digestOf(item)) ?? images[0];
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
  const imageCache: ImageCache = new Map();
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];
  let lastView: RolloutView | undefined;
  let lastMismatch: string | undefined;

  while (options.clock.now() <= deadline) {
    try {
      const view = await discoverRollout(options.client, options.appName, options.serverId, desired);
      lastView = view;
      last = view.live;
      const services = resolveDesiredServices(desired, view.live.length > 0 ? view.live : view.tasks, options.appName);
      if (services.length === 0) {
        stableSince = undefined;
        lastMismatch = undefined;
        await options.clock.sleep(options.pollIntervalMs);
        continue;
      }

      const rollback = evaluateRollout(view.tasks, options.previous, desired, options.appName);
      if (rollback.rolledBack) {
        throw new ActionError(rollback.reason ?? "Swarm rollout rolled back", "rolled-back", view.tasks);
      }

      let allStable = true;
      lastMismatch = undefined;
      for (const service of services) {
        const inspect = await inspectService(options.client, options.appName, service.name, options.serverId);
        const running = view.live.filter(
          (item) => swarmServiceName(item, options.appName) === service.name && isRunning(item),
        );
        const liveIds = running.map(taskKey).filter((value) => value.length > 0);
        const checkImageEarly =
          Boolean(options.expectedImage) &&
          (imageServices === undefined || imageServices.includes(service.name));
        const inspectImageMatches =
          Boolean(options.expectedImage) &&
          inspect?.image !== undefined &&
          imageMatches(inspect.image, options.expectedImage ?? "");
        const containerImages = await imagesForService(
          options.client,
          service.name,
          options.appName,
          options.serverId,
          view,
          imageCache,
          checkImageEarly && !inspectImageMatches,
        );
        const observedImage = inspect?.image ?? containerImages[0];

        const tracker = progress.get(service.name) ?? emptyProgress();
        const snapshot = previousByName.get(service.name);
        const state = (inspect?.updateState ?? "").toLowerCase();
        if (IN_PROGRESS_STATES.has(state)) {
          tracker.sawUpdating = true;
        }
        observeIdentityProgress(tracker, snapshot, options.previous, service.name, options.appName, liveIds);
        if (snapshot) {
          if (snapshot.updateState !== undefined && inspect?.updateState !== snapshot.updateState) {
            tracker.sawStateChange = true;
          }
          if (
            snapshot.versionIndex !== undefined &&
            inspect?.versionIndex !== undefined &&
            inspect.versionIndex !== snapshot.versionIndex
          ) {
            tracker.sawVersionChange = true;
          }
          if (snapshot.image && observedImage && observedImage !== snapshot.image) {
            tracker.sawImageChange = true;
          }
        } else if (options.previous.snapshotFailed || hadRunningTasks(options.previous, service.name, options.appName)) {
          observeBaselineProgress(tracker, inspect, state, observedImage, liveIds);
        }
        progress.set(service.name, tracker);

        const updateStarted =
          tracker.sawUpdating ||
          tracker.sawStateChange ||
          tracker.sawVersionChange ||
          tracker.sawImageChange ||
          tracker.sawIdentityChange;
        const staleUnchanged =
          snapshot !== undefined &&
          inspect !== undefined &&
          snapshot.versionIndex === inspect.versionIndex &&
          (snapshot.updateState ?? "") === (inspect.updateState ?? "") &&
          !tracker.sawIdentityChange;

        if (inspect && FAILURE_STATES.has(state)) {
          if (!updateStarted || staleUnchanged) {
            allStable = false;
            continue;
          }
          throw new ActionError(`Swarm service ${service.name} update ${state}`, "rolled-back", inspect);
        }

        if (inspect && (IN_PROGRESS_STATES.has(state) || (state !== "" && state !== "completed"))) {
          allStable = false;
          continue;
        }

        const replicas = service.replicas ?? inspect?.replicas;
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
          const matched =
            (inspect?.image !== undefined && imageMatches(inspect.image, options.expectedImage)) ||
            containerImages.some((image) => imageMatches(image, options.expectedImage ?? ""));
          if (!matched) {
            allStable = false;
            lastMismatch = `Service ${service.name} image ${observedImage ?? "unknown"} does not match ${options.expectedImage}`;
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
            observedImage,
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

  throw timeoutError(options, lastView, desired, lastMismatch, last);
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
  const imageCache: ImageCache = new Map();
  let stableSince: number | undefined;
  let last: ContainerRecord[] = [];
  let lastView: RolloutView | undefined;
  let lastMismatch: string | undefined;

  while (options.clock.now() <= deadline) {
    try {
      const view = await discoverRollout(options.client, options.appName, options.serverId, desired);
      lastView = view;
      last = view.live.length > 0 ? view.live : view.tasks;
      const scopedTasks = filterServices(view.tasks, desired, options.appName);
      const scopedLive = filterServices(view.live, desired, options.appName);
      const evaluation = evaluateRollout(
        scopedTasks.length > 0 ? scopedTasks : scopedLive,
        options.previous,
        desired,
        options.appName,
      );
      if (evaluation.rolledBack) {
        throw new ActionError(evaluation.reason ?? "Swarm rollout rolled back", "rolled-back", scopedTasks);
      }
      if (evaluation.stable) {
        if (options.expectedImage) {
          const inspected = await assertExpectedImage(
            options.client,
            options.expectedImage,
            options.appName,
            options.serverId,
            imageDesired.length > 0 ? imageDesired : desired,
            view,
            imageCache,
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
          return scopedLive.length > 0 ? scopedLive : scopedTasks;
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

  throw timeoutError(options, lastView, desired, lastMismatch, last);
}

async function snapshotServices(
  client: DokployClient,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
  view: RolloutView,
): Promise<SwarmServiceSnapshot[]> {
  const services = resolveDesiredServices(desired, view.live.length > 0 ? view.live : view.tasks, appName);
  const snapshots: SwarmServiceSnapshot[] = [];
  for (const service of services) {
    const inspect = await inspectServiceWithRetry(client, appName, service.name, serverId);
    const liveIds = view.live
      .filter((item) => swarmServiceName(item, appName) === service.name)
      .map(taskKey)
      .filter((value) => value.length > 0);
    if (!inspect && liveIds.length === 0) {
      continue;
    }
    snapshots.push({
      name: service.name,
      versionIndex: inspect?.versionIndex,
      updateState: inspect?.updateState,
      image: inspect?.image,
      replicas: inspect?.replicas,
      liveIds,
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
  const targets = uniqueStrings([swarmServiceTarget(appName, serviceName), serviceName]);
  for (const target of targets) {
    try {
      const payload = unwrapPayload(await client.getInspect(target, serverId));
      const record = Array.isArray(payload) ? payload.find(isRecord) : isRecord(payload) ? payload : undefined;
      if (!record || !isSwarmServiceInspect(record)) {
        continue;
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
        continue;
      }
      throw error;
    }
  }
  return undefined;
}

async function assertExpectedImage(
  client: DokployClient,
  expectedImage: string,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
  view: RolloutView,
  cache: ImageCache,
): Promise<{ ready: boolean; reason?: string }> {
  const dockerContainers = filterServices(
    view.inspectable.length > 0 ? view.inspectable : view.live,
    desired,
    appName,
  ).filter(isDockerRunning);

  if (dockerContainers.length === 0) {
    return { ready: false, reason: "No running containers were available to inspect" };
  }

  for (const container of dockerContainers) {
    const containerId = dockerContainerId(container);
    if (!containerId) {
      return { ready: false, reason: "Unable to inspect Swarm images: running container is missing a Docker container id" };
    }
    const images = await cachedContainerImages(client, containerId, serverId, cache);
    if (images.length === 0) {
      return { ready: false, reason: `Container ${containerId} inspect did not return Config.Image` };
    }
    if (!images.some((image) => imageMatches(image, expectedImage))) {
      return {
        ready: false,
        reason: `Container ${containerId} image ${images[0] ?? "unknown"} does not match ${expectedImage}`,
      };
    }
  }
  return { ready: true };
}

async function imagesForService(
  client: DokployClient,
  serviceName: string,
  appName: string,
  serverId: string | undefined,
  view: RolloutView,
  cache: ImageCache,
  needed: boolean,
): Promise<string[]> {
  if (!needed) {
    return [];
  }
  const containers = filterServices(
    view.inspectable.length > 0 ? view.inspectable : view.live,
    [{ name: serviceName }],
    appName,
  ).filter(isDockerRunning);
  const images: string[] = [];
  for (const container of containers) {
    const containerId = dockerContainerId(container);
    if (!containerId) {
      continue;
    }
    images.push(...(await cachedContainerImages(client, containerId, serverId, cache)));
  }
  return images;
}

async function cachedContainerImages(
  client: DokployClient,
  containerId: string,
  serverId: string | undefined,
  cache: ImageCache,
): Promise<string[]> {
  const cached = cache.get(containerId);
  if (cached) {
    return cached;
  }
  try {
    const config = await client.getContainerConfig(containerId, serverId);
    const images = extractContainerImages(config);
    if (images.length > 0) {
      cache.set(containerId, images);
    }
    return images;
  } catch (error) {
    if (isFailFastPollError(error)) {
      throw error;
    }
    if (isTransientPollError(error) || isMissingInspect(error)) {
      return [];
    }
    throw error;
  }
}

async function listPrefixedServiceTasks(
  client: DokployClient,
  appName: string,
  serverId: string | undefined,
  desired: DesiredService[],
  stack: ContainerRecord[],
  match: ContainerRecord[],
): Promise<ContainerRecord[]> {
  if (stack.length > 0 || match.length > 0 || desired.length === 0) {
    return [];
  }
  const collected: ContainerRecord[] = [];
  for (const service of desired) {
    const rows = await client.listServiceContainers(swarmServiceTarget(appName, service.name), serverId);
    collected.push(...rows);
  }
  return collected;
}

function hasObservedProgress(
  tracker: ServiceProgress,
  inspect: ServiceInspect | undefined,
  expectedImage: string | undefined,
  checkImage: boolean,
  firstDeploy: boolean,
  observedImage: string | undefined,
): boolean {
  if (firstDeploy) {
    return true;
  }
  if (
    tracker.sawVersionChange ||
    tracker.sawUpdating ||
    tracker.sawImageChange ||
    tracker.sawStateChange ||
    tracker.sawIdentityChange
  ) {
    return true;
  }
  if (
    checkImage &&
    expectedImage &&
    digestOf(expectedImage) &&
    observedImage &&
    imageMatches(observedImage, expectedImage)
  ) {
    const state = (inspect?.updateState ?? "completed").toLowerCase();
    return state === "completed" || !inspect?.updateState;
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
  if (serviceName.startsWith(`${appName}_`) || serviceName.startsWith(`${appName}-`)) {
    return serviceName;
  }
  return `${appName}_${serviceName}`;
}

function observeBaselineProgress(
  tracker: ServiceProgress,
  inspect: ServiceInspect | undefined,
  state: string,
  image: string | undefined,
  liveIds: string[],
): void {
  const completed = state === "" || state === "completed";
  if (!completed) {
    if (tracker.baselineVersion === undefined && inspect?.versionIndex !== undefined) {
      tracker.baselineVersion = inspect.versionIndex;
    }
    if (tracker.baselineImage === undefined && image) {
      tracker.baselineImage = image;
    }
    if (tracker.baselineState === undefined) {
      tracker.baselineState = state;
    }
    if (tracker.baselineIds === undefined && liveIds.length > 0) {
      tracker.baselineIds = liveIds;
    }
  }
  if (
    tracker.baselineVersion !== undefined &&
    inspect?.versionIndex !== undefined &&
    inspect.versionIndex !== tracker.baselineVersion
  ) {
    tracker.sawVersionChange = true;
  }
  if (tracker.baselineImage && image && image !== tracker.baselineImage) {
    tracker.sawImageChange = true;
  }
  if (tracker.baselineState !== undefined && state !== tracker.baselineState) {
    tracker.sawStateChange = true;
  }
  if (tracker.baselineIds && idsChanged(tracker.baselineIds, liveIds)) {
    tracker.sawIdentityChange = true;
  }
}

function observeIdentityProgress(
  tracker: ServiceProgress,
  snapshot: SwarmServiceSnapshot | undefined,
  previous: SwarmSnapshot,
  serviceName: string,
  appName: string,
  liveIds: string[],
): void {
  const baseline = snapshot?.liveIds ?? previousLiveIdsForService(previous, serviceName, appName);
  if (baseline.length > 0 && liveIds.length > 0 && idsChanged(baseline, liveIds)) {
    tracker.sawIdentityChange = true;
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
  const explicit = stringField(container, "containerId", "ContainerId", "Id", "ID") ?? container.containerId;
  if (!explicit || PLACEHOLDER_IDS.has(explicit)) {
    return undefined;
  }
  if (container.taskId && explicit === container.taskId) {
    return undefined;
  }
  if (container.rolloutSource === "task") {
    return undefined;
  }
  const name = (container.name ?? "").replace(/^\//, "");
  const slotMatch = SWARM_SLOT_NAME.exec(name);
  if (slotMatch && !slotMatch[3] && container.rolloutSource !== "container") {
    return undefined;
  }
  return explicit;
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
    const message = error.message.toLowerCase();
    return message.includes("unexpected") || message.includes("not found");
  }
  return false;
}

export function isRunning(container: ContainerRecord): boolean {
  if (isFailed(container) || isShutdown(container)) {
    return false;
  }
  const current = `${container.currentState ?? ""} ${container.status ?? ""}`.trim().toLowerCase();
  if (current.startsWith("running") || current.includes(" running") || current.startsWith("up ") || current === "up") {
    return true;
  }
  if (!container.currentState && (container.state ?? "").toLowerCase() === "running") {
    return true;
  }
  return false;
}

function isDockerRunning(container: ContainerRecord): boolean {
  return isRunning(container) || (container.state ?? "").toLowerCase() === "running";
}

function isLiveTask(container: ContainerRecord): boolean {
  return isRunning(container) || isStarting(container);
}

function isStarting(container: ContainerRecord): boolean {
  const state = `${container.currentState ?? ""} ${container.status ?? ""} ${container.state ?? ""}`.toLowerCase();
  return (
    state.includes("preparing") ||
    state.includes("starting") ||
    state.includes("pending") ||
    state.includes("assigned") ||
    state.includes("accepted") ||
    state.includes("ready")
  );
}

function isFailed(container: ContainerRecord): boolean {
  const state = `${container.currentState ?? ""} ${container.state ?? ""} ${container.status ?? ""}`.toLowerCase();
  return state.includes("failed") || state.includes("rejected");
}

function isShutdownWithError(container: ContainerRecord): boolean {
  const state = (container.currentState ?? container.state ?? "").toLowerCase();
  return state.includes("shutdown") && Boolean(taskError(container));
}

function isHistoricalShutdown(container: ContainerRecord): boolean {
  return isShutdown(container) || (container.desiredState ?? container.state ?? "").toLowerCase() === "shutdown";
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
  const state = `${container.currentState ?? ""} ${container.state ?? ""} ${container.status ?? ""}`.toLowerCase();
  return state.includes("shutdown") || state.includes("complete");
}

function runningContainers(containers: ContainerRecord[]): ContainerRecord[] {
  return containers.filter(isRunning);
}

function inspectableContainers(containers: ContainerRecord[]): ContainerRecord[] {
  return containers.filter((item) => Boolean(dockerContainerId(item)));
}

function uniqueContainers(containers: ContainerRecord[]): ContainerRecord[] {
  const seen = new Set<string>();
  const unique: ContainerRecord[] = [];
  for (const container of containers) {
    const key = `${taskKey(container)}:${container.name ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(container);
  }
  return unique;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function stripAppPrefix(value: string, appName: string): string {
  for (const prefix of [`${appName}_`, `${appName}-`]) {
    if (value.startsWith(prefix) && value.length > prefix.length) {
      return value.slice(prefix.length);
    }
  }
  return value;
}

function emptyProgress(): ServiceProgress {
  return {
    sawUpdating: false,
    sawStateChange: false,
    sawVersionChange: false,
    sawImageChange: false,
    sawIdentityChange: false,
  };
}

function idsChanged(previous: string[], current: string[]): boolean {
  if (previous.length !== current.length) {
    return true;
  }
  const left = [...previous].sort();
  const right = [...current].sort();
  return left.some((value, index) => value !== right[index]);
}

function previousLiveIdsOf(previous: SwarmSnapshot): string[] {
  if (previous.liveIds && previous.liveIds.length > 0) {
    return previous.liveIds;
  }
  return previous.containers.filter(isRunning).map(taskKey).filter((value) => value.length > 0);
}

function previousLiveIdsForService(previous: SwarmSnapshot, serviceName: string, appName: string): string[] {
  return previous.containers
    .filter((item) => swarmServiceName(item, appName) === serviceName && isRunning(item))
    .map(taskKey)
    .filter((value) => value.length > 0);
}

function tagSource(containers: ContainerRecord[], source: "task" | "container"): ContainerRecord[] {
  return containers.map((container) => ({ ...container, rolloutSource: source }));
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function timeoutError(
  options: {
    appName: string;
    expectedImage?: string;
    swarmServices?: string;
  },
  view: RolloutView | undefined,
  desired: DesiredService[],
  mismatch: string | undefined,
  last: ContainerRecord[],
): ActionError {
  const diagnostic = describeRollout(options.appName, view, desired, options.expectedImage);
  const parts = ["Timed out waiting for Swarm rollout"];
  if (mismatch) {
    parts.push(mismatch);
  }
  if (diagnostic) {
    parts.push(diagnostic);
  }
  return new ActionError(parts.join(": "), "timeout", last);
}

function describeRollout(
  appName: string,
  view: RolloutView | undefined,
  desired: DesiredService[],
  expectedImage: string | undefined,
): string {
  if (!view) {
    return "no Swarm snapshot was collected";
  }
  const services = desired.length > 0 ? desired : inferServices(view.live.length > 0 ? view.live : view.tasks, appName);
  const seen = services
    .filter((service) => service.name.length > 0)
    .map((service) => {
      const running = view.live.filter((item) => swarmServiceName(item, appName) === service.name && isRunning(item));
      const expected = service.replicas !== undefined ? String(service.replicas) : "?";
      return `${service.name} ${running.length}/${expected} running`;
    });
  const historical = view.tasks.filter((item) => !isRunning(item)).length;
  const bits = [
    seen.length > 0 ? `seen ${seen.join(", ")}` : "seen no matching services",
    `live ${view.live.length}`,
    `tasks ${view.tasks.length}`,
  ];
  if (historical > 0) {
    bits.push(`historical ${historical}`);
  }
  if (expectedImage) {
    bits.push(`expected image ${expectedImage}`);
  }
  return bits.join("; ");
}
