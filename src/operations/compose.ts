import { writeFile } from "node:fs/promises";
import { sanitizeDeploymentLogs } from "../client/redact.js";
import { mergeEnv } from "../env/merge.js";
import { asId } from "../util/id.js";
import { ActionError } from "../errors.js";
import { resolveCompose, requireValue } from "../resolve/index.js";
import type { ComposeRecord, OperationResult } from "../types.js";
import { asArray, isRecord, stringField } from "../util/json.js";
import { waitForNewDeployment, deploymentIds } from "../wait/deployment.js";
import { waitForHealthUrl } from "../wait/health.js";
import { snapshotSwarm, waitForSwarmRollout } from "../wait/swarm.js";
import type { OperationContext } from "./context.js";
import { healthTimeoutMs, inputSecrets, pollMs, skipped, success, timeoutMs } from "./context.js";
import { runDownBeforeDelete } from "./down.js";
import {
  createdResult,
  guardCompose,
  mutate,
  payloadObject,
  pickDefined,
  requireComposeId,
  requireEnvironmentId,
} from "./helpers.js";

export async function runComposeOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "compose-list":
      return listCompose(ctx);
    case "compose-get":
      return getCompose(ctx);
    case "compose-create":
      return createCompose(ctx);
    case "compose-ensure":
      return ensureCompose(ctx);
    case "compose-update":
      return updateCompose(ctx);
    case "compose-set-env":
      return setComposeEnv(ctx);
    case "compose-deploy":
      return deployCompose(ctx);
    case "compose-run-command":
      return runComposeCommand(ctx);
    case "compose-start":
      return simpleComposeMutation(ctx, "compose.start");
    case "compose-stop":
      return simpleComposeMutation(ctx, "compose.stop");
    case "compose-cancel":
      return simpleComposeMutation(ctx, "compose.cancelDeployment");
    case "compose-destroy":
      return destroyCompose(ctx);
    case "compose-services":
      return success({
        resourceType: "compose",
        resourceId: requireComposeId(ctx),
        result: await ctx.client.get("compose.loadServices", {
          composeId: requireComposeId(ctx),
          type: "fetch",
        }),
      });
    case "compose-logs":
      return composeLogs(ctx);
    case "compose-move":
      return moveCompose(ctx);
    default:
      throw new Error(`Unsupported compose operation ${ctx.inputs.action}`);
  }
}

async function listCompose(ctx: OperationContext): Promise<OperationResult> {
  const result = await ctx.client.searchCompose({
    name: ctx.inputs.composeName,
    appName: ctx.inputs.appName,
    environmentId: ctx.target.environmentId,
    projectId: ctx.target.projectId,
    q: ctx.inputs.search,
  });
  return success({ resourceType: "compose", result });
}

async function getCompose(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  return success({
    resourceType: "compose",
    resourceId: compose.composeId,
    appName: compose.appName,
    result: compose,
  });
}

function composeSourceFields(ctx: OperationContext): Record<string, unknown> {
  const githubSource = Boolean(
    ctx.inputs.owner || ctx.inputs.repository || ctx.inputs.githubId || ctx.inputs.branch,
  );
  return pickDefined({
    name: ctx.inputs.name ?? ctx.inputs.composeName,
    appName: ctx.inputs.appName,
    description: ctx.inputs.description,
    composeFile: ctx.inputs.composeFile,
    composeType: ctx.inputs.composeType,
    sourceType: ctx.inputs.sourceType ?? (ctx.inputs.composeFile ? "raw" : githubSource ? "github" : undefined),
    composePath: ctx.inputs.composePath,
    command: ctx.inputs.command,
    isolatedDeployment: ctx.inputs.isolatedDeployment,
    owner: ctx.inputs.owner,
    repository: ctx.inputs.repository,
    githubId: ctx.inputs.githubId,
    branch: ctx.inputs.branch,
    autoDeploy: ctx.inputs.autoDeploy,
    pullImages: ctx.inputs.pullImages,
    customGitUrl: ctx.inputs.customGitUrl,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
  });
}

async function createCompose(ctx: OperationContext): Promise<OperationResult> {
  const environmentId = requireEnvironmentId(ctx);
  const name = requireValue(ctx.inputs.composeName ?? ctx.inputs.name, "compose-name is required");
  const body = pickDefined({
    environmentId,
    ...composeSourceFields(ctx),
    name,
    ...payloadObject(ctx),
  });
  return mutate(ctx, body, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("compose.create", body);
    const composeId = asId(created.composeId);
    const appName = typeof created.appName === "string" ? created.appName : ctx.inputs.appName;
    if (needsComposeUpdate(ctx) || Object.keys(composeSourceFields(ctx)).length > 0) {
      await ctx.client.post(
        "compose.update",
        pickDefined({
          composeId,
          ...composeSourceFields(ctx),
          name,
          ...payloadObject(ctx),
        }),
      );
    }
    if (ctx.inputs.env || ctx.inputs.envJson) {
      const env = mergeEnv({
        current: "",
        incoming: ctx.inputs.env,
        incomingJson: ctx.inputs.envJson,
        mode: "replace",
      });
      await ctx.client.post("compose.saveEnvironment", {
        composeId,
        env,
        createEnvFile: ctx.inputs.createEnvFile ?? true,
      });
    }
    const result = createdResult("compose", composeId, created, appName);
    return { ...result, created: true, result: { created: true, compose: created } };
  });
}

async function ensureCompose(ctx: OperationContext): Promise<OperationResult> {
  const existing = await resolveCompose(ctx.client, ctx.inputs);
  if (existing) {
    guardCompose(ctx, existing);
    const shouldUpdate =
      Boolean(ctx.inputs.composeFile) ||
      Boolean(ctx.inputs.env) ||
      Boolean(ctx.inputs.envJson) ||
      needsComposeUpdate(ctx) ||
      Object.keys(payloadObject(ctx)).length > 0;
    if (shouldUpdate) {
      ctx.target.composeId = existing.composeId;
      if (ctx.inputs.env || ctx.inputs.envJson) {
        await setComposeEnv(ctx);
      }
      if (
        ctx.inputs.composeFile ||
        needsComposeUpdate(ctx) ||
        Object.keys(payloadObject(ctx)).length > 0
      ) {
        await updateCompose(ctx);
      }
    }
    return success({
      resourceType: "compose",
      resourceId: existing.composeId,
      appName: existing.appName,
      created: false,
      result: { created: false, compose: existing },
      message: "Compose already exists",
    });
  }
  const created = await createCompose(ctx);
  if (created.status === "dry-run") {
    return created;
  }
  return { ...created, created: true };
}

function needsComposeUpdate(ctx: OperationContext): boolean {
  return Boolean(
    ctx.inputs.description ||
      ctx.inputs.composePath ||
      ctx.inputs.command ||
      ctx.inputs.sourceType ||
      ctx.inputs.composeType ||
      ctx.inputs.owner ||
      ctx.inputs.repository ||
      ctx.inputs.githubId ||
      ctx.inputs.branch ||
      ctx.inputs.autoDeploy !== undefined ||
      ctx.inputs.pullImages !== undefined ||
      ctx.inputs.customGitUrl ||
      ctx.inputs.isolatedDeployment !== undefined,
  );
}

async function updateCompose(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  const body = pickDefined({
    composeId: compose.composeId,
    ...composeSourceFields(ctx),
    ...payloadObject(ctx),
  });
  return mutate(ctx, body, async () => {
    const updated = await ctx.client.post("compose.update", body);
    return success({
      resourceType: "compose",
      resourceId: compose.composeId,
      appName: compose.appName,
      result: updated,
    });
  });
}

async function setComposeEnv(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  const env = mergeEnv({
    current: compose.env,
    incoming: ctx.inputs.env,
    incomingJson: ctx.inputs.envJson,
    deleteKeys: ctx.inputs.envDeleteKeys,
    mode: ctx.inputs.envMergeMode,
  });
  return mutate(ctx, { composeId: compose.composeId, env }, async () => {
    await ctx.client.post("compose.saveEnvironment", {
      composeId: compose.composeId,
      env,
      createEnvFile: ctx.inputs.createEnvFile ?? true,
    });
    return success({
      resourceType: "compose",
      resourceId: compose.composeId,
      appName: compose.appName,
      result: { envUpdated: true },
    });
  });
}

export async function deployCompose(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  if (ctx.inputs.env || ctx.inputs.envJson) {
    await setComposeEnv({ ...ctx, inputs: { ...ctx.inputs, dryRun: ctx.inputs.dryRun } });
  }
  const procedure = ctx.inputs.redeploy ? "compose.redeploy" : "compose.deploy";
  const body = pickDefined({
    composeId: compose.composeId,
    title: ctx.inputs.title,
    description: ctx.inputs.description,
    freshVolumes: ctx.inputs.freshVolumes,
  });
  return mutate(ctx, { procedure, body }, async () => {
    const previous = deploymentIds(await ctx.client.listComposeDeployments(compose.composeId));
    const swarmBefore = ctx.inputs.verifySwarmRollout
      ? await snapshotSwarm(ctx.client, compose.appName, compose.serverId ?? ctx.inputs.serverId, {
          swarmServices: ctx.inputs.swarmServices,
          verification: ctx.inputs.rolloutVerification,
          log: ctx.log,
        })
      : undefined;
    await ctx.client.trigger(procedure, body);
    if (!ctx.inputs.wait) {
      return success({
        resourceType: "compose",
        resourceId: compose.composeId,
        appName: compose.appName,
        result: { triggered: true },
      });
    }
    const deadline = ctx.clock.now() + timeoutMs(ctx.inputs);
    try {
      const deployment = await waitForNewDeployment({
        client: ctx.client,
        previousIds: previous,
        list: () => ctx.client.listComposeDeployments(compose.composeId),
        timeoutMs: timeoutMs(ctx.inputs),
        pollIntervalMs: pollMs(ctx.inputs),
        clock: ctx.clock,
        deadline,
        fallbackStatus: async () => (await ctx.client.getCompose(compose.composeId)).composeStatus,
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      });
      if (ctx.inputs.verifySwarmRollout) {
        await waitForSwarmRollout({
          client: ctx.client,
          appName: compose.appName,
          serverId: compose.serverId ?? ctx.inputs.serverId,
          previous: swarmBefore ?? { containers: [], taskIds: [], services: [] },
          expectedImage: ctx.inputs.expectedImage,
          expectedImageServices: ctx.inputs.expectedImageServices,
          swarmServices: ctx.inputs.swarmServices,
          verification: ctx.inputs.rolloutVerification,
          requireProgress: true,
          stableSeconds: ctx.inputs.rolloutStableSeconds,
          timeoutMs: timeoutMs(ctx.inputs),
          pollIntervalMs: pollMs(ctx.inputs),
          clock: ctx.clock,
          deadline,
        });
      }
      if (ctx.inputs.healthUrl) {
        await waitForHealthUrl({
          url: ctx.inputs.healthUrl,
          timeoutMs: healthTimeoutMs(ctx.inputs),
          pollIntervalMs: pollMs(ctx.inputs),
          clock: ctx.clock,
          expectedStatus: ctx.inputs.healthExpectedStatus,
          fetchImpl: ctx.fetchImpl,
        });
      }
      const url = await firstComposeUrl(ctx, compose.composeId);
      return success({
        resourceType: "compose",
        resourceId: compose.composeId,
        appName: compose.appName,
        deploymentId: deployment.deploymentId,
        deploymentStatus: deployment.status,
        url,
        result: { deployment, composeId: compose.composeId },
      });
    } catch (error) {
      await attachDeploymentLogs(ctx, compose.composeId);
      throw error;
    }
  });
}

async function runComposeCommand(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  const command = requireValue(ctx.inputs.command, "command is required");
  if (ctx.inputs.serviceName) {
    return runComposeServiceCommand(ctx, compose, command);
  }
  const previousCommand = ctx.inputs.restoreCommand ?? compose.command ?? "";
  return mutate(ctx, { composeId: compose.composeId, command }, async () => {
    await ctx.client.post("compose.update", { composeId: compose.composeId, command });
    try {
      return await deployCompose({
        ...ctx,
        inputs: { ...ctx.inputs, action: "compose-deploy", wait: true },
      });
    } finally {
      await ctx.client.post("compose.update", { composeId: compose.composeId, command: previousCommand });
    }
  });
}

async function runComposeServiceCommand(
  ctx: OperationContext,
  compose: ComposeRecord,
  command: string,
): Promise<OperationResult> {
  const body = {
    name: `ci-${Date.now()}`,
    cronExpression: "0 0 1 1 *",
    command,
    scheduleType: "compose",
    composeId: compose.composeId,
    serviceName: ctx.inputs.serviceName,
    appName: compose.appName,
    shellType: ctx.inputs.shellType ?? "sh",
    enabled: false,
  };
  return mutate(ctx, body, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("schedule.create", body);
    const scheduleId = asId(created.scheduleId);
    try {
      await ctx.client.trigger("schedule.runManually", { scheduleId });
      const deployments = await ctx.client.listDeploymentsByType(scheduleId, "schedule");
      return success({
        resourceType: "compose",
        resourceId: compose.composeId,
        appName: compose.appName,
        result: { scheduleId, deployments },
      });
    } finally {
      if (scheduleId) {
        await ctx.client.post("schedule.delete", { scheduleId });
      }
    }
  });
}

async function simpleComposeMutation(ctx: OperationContext, procedure: string): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  return mutate(ctx, { procedure, composeId: compose.composeId }, async () => {
    const result = await ctx.client.post(procedure, { composeId: compose.composeId });
    return success({
      resourceType: "compose",
      resourceId: compose.composeId,
      appName: compose.appName,
      result,
    });
  });
}

async function destroyCompose(ctx: OperationContext): Promise<OperationResult> {
  const compose = await resolveCompose(ctx.client, ctx.inputs);
  if (!compose) {
    if (ctx.inputs.ignoreMissing) {
      return skipped("Compose service not found");
    }
    throw new ActionError("Compose service not found");
  }
  ctx.target.composeId = compose.composeId;
  ctx.target.appName = compose.appName;
  guardCompose(ctx, compose);
  const body = { composeId: compose.composeId, deleteVolumes: ctx.inputs.deleteVolumes };
  return mutate(ctx, { ...body, downBeforeDelete: ctx.inputs.downBeforeDelete }, async () => {
    await runDownBeforeDelete(ctx, compose);
    await ctx.client.post("compose.delete", body);
    return success({
      resourceType: "compose",
      resourceId: compose.composeId,
      appName: compose.appName,
      result: { deleted: true, deleteVolumes: ctx.inputs.deleteVolumes },
    });
  });
}

async function composeLogs(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  const containerId = await resolveLogContainerId(ctx, compose);
  const logsPayload = await ctx.client.get("compose.readLogs", {
    composeId: compose.composeId,
    containerId,
    tail: ctx.inputs.tail,
    search: ctx.inputs.search,
  });
  const logs = stringifyLogs(logsPayload);
  if (ctx.inputs.logFile) {
    await writeFile(ctx.inputs.logFile, logs.endsWith("\n") ? logs : `${logs}\n`, "utf8");
  }
  return success({
    resourceType: "compose",
    resourceId: compose.composeId,
    appName: compose.appName,
    result: { logs, containerId, logFile: ctx.inputs.logFile },
  });
}

async function resolveLogContainerId(ctx: OperationContext, compose: ComposeRecord): Promise<string> {
  if (ctx.inputs.containerId) {
    return ctx.inputs.containerId;
  }
  const services = await ctx.client.get("compose.loadServices", {
    composeId: compose.composeId,
    type: "fetch",
  });
  const fromServices = pickContainer(services, ctx.inputs.serviceName, ctx.inputs.containerNamePattern);
  if (fromServices) {
    return fromServices;
  }
  const containers = await ctx.client.listStackContainers(
    compose.appName,
    compose.serverId ?? ctx.inputs.serverId,
  );
  const fallback =
    containers.length > 0
      ? containers
      : await ctx.client.listMatchingContainers(compose.appName, undefined, compose.serverId ?? ctx.inputs.serverId);
  const matched = fallback.find((container) =>
    matchesContainer(container.name, container.serviceName, ctx.inputs.serviceName, ctx.inputs.containerNamePattern),
  );
  const containerId = matched?.containerId ?? fallback[0]?.containerId;
  if (!containerId) {
    throw new ActionError("Unable to resolve a container for compose-logs. Provide container-id, service-name, or container-name-pattern.");
  }
  return containerId;
}

function pickContainer(payload: unknown, serviceName?: string, pattern?: string): string | undefined {
  const records = asArray(payload).filter(isRecord);
  const nested = records.length > 0 ? records : flattenServiceRecords(payload);
  for (const record of nested) {
    const name = stringField(record, "name", "Name", "containerName", "serviceName", "Service");
    const service = stringField(record, "serviceName", "Service", "name", "Name");
    if (!matchesContainer(name, service, serviceName, pattern)) {
      continue;
    }
    const containerId = stringField(record, "containerId", "ContainerId", "id", "Id", "ID");
    if (containerId) {
      return containerId;
    }
  }
  return undefined;
}

function flattenServiceRecords(payload: unknown): Record<string, unknown>[] {
  if (!isRecord(payload)) {
    return [];
  }
  const collected: Record<string, unknown>[] = [];
  for (const value of Object.values(payload)) {
    if (Array.isArray(value)) {
      collected.push(...value.filter(isRecord));
    }
  }
  return collected;
}

function matchesContainer(
  name: string | undefined,
  serviceName: string | undefined,
  expectedService?: string,
  pattern?: string,
): boolean {
  if (!expectedService && !pattern) {
    return true;
  }
  if (expectedService && (serviceName === expectedService || name === expectedService || (name ?? "").includes(expectedService))) {
    return true;
  }
  if (pattern) {
    try {
      const regex = new RegExp(pattern);
      return regex.test(name ?? "") || regex.test(serviceName ?? "");
    } catch {
      return (name ?? "").includes(pattern) || (serviceName ?? "").includes(pattern);
    }
  }
  return false;
}

function stringifyLogs(payload: unknown): string {
  if (typeof payload === "string") {
    return payload;
  }
  if (Array.isArray(payload)) {
    return payload.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n");
  }
  if (isRecord(payload)) {
    const text = stringField(payload, "logs", "log", "data", "message");
    if (text) {
      return text;
    }
  }
  return JSON.stringify(payload ?? "");
}

async function moveCompose(ctx: OperationContext): Promise<OperationResult> {
  const compose = await loadCompose(ctx);
  guardCompose(ctx, compose);
  const targetEnvironmentId = requireValue(ctx.inputs.targetEnvironmentId, "target-environment-id is required");
  return mutate(ctx, { composeId: compose.composeId, targetEnvironmentId }, async () => {
    const result = await ctx.client.post("compose.move", {
      composeId: compose.composeId,
      targetEnvironmentId,
    });
    return success({
      resourceType: "compose",
      resourceId: compose.composeId,
      appName: compose.appName,
      result,
    });
  });
}

async function loadCompose(ctx: OperationContext): Promise<ComposeRecord> {
  const compose = await resolveCompose(ctx.client, ctx.inputs);
  if (!compose) {
    throw new ActionError("Compose service not found");
  }
  ctx.target.composeId = compose.composeId;
  ctx.target.appName = compose.appName;
  return compose;
}

async function firstComposeUrl(ctx: OperationContext, composeId: string): Promise<string | undefined> {
  const domains = await ctx.client.listDomainsForCompose(composeId);
  const host = domains[0]?.host;
  if (!host) {
    return undefined;
  }
  const https = domains[0]?.https !== false;
  return `${https ? "https" : "http"}://${host}`;
}

async function attachDeploymentLogs(ctx: OperationContext, composeId: string): Promise<void> {
  try {
    const latest = (await ctx.client.listComposeDeployments(composeId)).sort(
      (left, right) => Date.parse(right.createdAt ?? "") - Date.parse(left.createdAt ?? ""),
    )[0];
    if (!latest) {
      return;
    }
    const logs = await ctx.client.readDeploymentLogs(latest.deploymentId, ctx.inputs.tail);
    const sanitized = sanitizeDeploymentLogs(logs, inputSecrets(ctx.inputs));
    ctx.log.warning(`Deployment logs for ${latest.deploymentId}:\n${sanitized}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.log.debug(`Unable to fetch deployment logs: ${message}`);
  }
}
