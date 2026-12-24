import { sanitizeDeploymentLogs } from "../client/redact.js";
import { mergeEnv } from "../env/merge.js";
import { asId } from "../util/id.js";
import { ActionError } from "../errors.js";
import { assertExpectedAppName, assertNotProtected } from "../guards/index.js";
import { resolveApplication, requireValue } from "../resolve/index.js";
import type { ApplicationRecord, OperationResult } from "../types.js";
import { deploymentIds, waitForNewDeployment } from "../wait/deployment.js";
import { waitForHealthUrl } from "../wait/health.js";
import type { OperationContext } from "./context.js";
import { inputSecrets, pollMs, success, timeoutMs } from "./context.js";
import {
  createdResult,
  mutate,
  payloadObject,
  pickDefined,
  requireApplicationId,
  requireEnvironmentId,
} from "./helpers.js";

export async function runApplicationOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "application-list":
      return success({
        resourceType: "application",
        result: await ctx.client.searchApplications({
          name: ctx.inputs.applicationName,
          environmentId: ctx.target.environmentId,
          projectId: ctx.target.projectId,
          q: ctx.inputs.search,
        }),
      });
    case "application-get": {
      const application = await loadApplication(ctx);
      return success({
        resourceType: "application",
        resourceId: application.applicationId,
        appName: application.appName,
        result: application,
      });
    }
    case "application-create":
      return createApplication(ctx);
    case "application-ensure":
      return ensureApplication(ctx);
    case "application-update":
      return updateApplication(ctx);
    case "application-set-source":
      return setApplicationSource(ctx);
    case "application-set-build":
      return setApplicationBuild(ctx);
    case "application-set-env":
      return setApplicationEnv(ctx);
    case "application-deploy":
      return deployApplication(ctx);
    case "application-start":
      return simpleApplicationMutation(ctx, "application.start");
    case "application-stop":
      return simpleApplicationMutation(ctx, "application.stop");
    case "application-reload":
      return simpleApplicationMutation(ctx, "application.reload");
    case "application-cancel":
      return simpleApplicationMutation(ctx, "application.cancelDeployment");
    case "application-delete":
      return deleteApplication(ctx);
    case "application-logs":
      return applicationLogs(ctx);
    case "application-rollback":
      return rollbackApplication(ctx);
    case "application-move":
      return moveApplication(ctx);
    default:
      throw new Error(`Unsupported application operation ${ctx.inputs.action}`);
  }
}

async function createApplication(ctx: OperationContext): Promise<OperationResult> {
  const environmentId = requireEnvironmentId(ctx);
  const name = requireValue(ctx.inputs.applicationName ?? ctx.inputs.name, "application-name is required");
  const body = pickDefined({
    environmentId,
    name,
    appName: ctx.inputs.appName,
    description: ctx.inputs.description,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
    sourceType: ctx.inputs.sourceType,
    ...payloadObject(ctx),
  });
  return mutate(ctx, body, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("application.create", body);
    return createdResult(
      "application",
      asId(created.applicationId),
      created,
      typeof created.appName === "string" ? created.appName : ctx.inputs.appName,
    );
  });
}

async function ensureApplication(ctx: OperationContext): Promise<OperationResult> {
  const existing = await resolveApplication(ctx.client, ctx.inputs);
  if (existing) {
    guardApplication(ctx, existing);
    return success({
      resourceType: "application",
      resourceId: existing.applicationId,
      appName: existing.appName,
      result: existing,
      message: "Application already exists",
    });
  }
  return createApplication(ctx);
}

async function updateApplication(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const body = pickDefined({
    applicationId: application.applicationId,
    name: ctx.inputs.name ?? ctx.inputs.applicationName,
    appName: ctx.inputs.appName,
    description: ctx.inputs.description,
    ...payloadObject(ctx),
  });
  return mutate(ctx, body, async () => {
    const result = await ctx.client.post("application.update", body);
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result,
    });
  });
}

async function setApplicationSource(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const sourceType = requireValue(ctx.inputs.sourceType, "source-type is required");
  return mutate(ctx, { applicationId: application.applicationId, sourceType }, async () => {
    switch (sourceType) {
      case "github":
        await ctx.client.post("application.saveGithubProvider", {
          applicationId: application.applicationId,
          repository: requireValue(ctx.inputs.repository, "repository is required"),
          owner: requireValue(ctx.inputs.owner, "owner is required"),
          branch: requireValue(ctx.inputs.branch, "branch is required"),
          buildPath: ctx.inputs.buildPath ?? "/",
          githubId: requireValue(ctx.inputs.githubId, "github-id is required"),
          triggerType: "push",
        });
        break;
      case "docker":
        await ctx.client.post("application.saveDockerProvider", {
          applicationId: application.applicationId,
          dockerImage: requireValue(ctx.inputs.dockerImage, "docker-image is required"),
          username: ctx.inputs.dockerUsername ?? "",
          password: ctx.inputs.dockerPassword ?? "",
          registryUrl: ctx.inputs.registryUrl ?? "",
        });
        break;
      case "git":
        await ctx.client.post("application.saveGitProvider", {
          applicationId: application.applicationId,
          customGitUrl: requireValue(ctx.inputs.customGitUrl, "custom-git-url is required"),
          customGitBranch: requireValue(ctx.inputs.branch, "branch is required"),
          customGitBuildPath: ctx.inputs.buildPath ?? "/",
          watchPaths: [],
        });
        break;
      default:
        await ctx.client.post("application.update", {
          applicationId: application.applicationId,
          sourceType,
          ...payloadObject(ctx),
        });
    }
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result: { sourceType },
    });
  });
}

async function setApplicationBuild(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const body = {
    applicationId: application.applicationId,
    buildType: ctx.inputs.buildType ?? application.buildType ?? "nixpacks",
    dockerfile: ctx.inputs.dockerfile ?? application.dockerfile ?? "",
    dockerContextPath: ctx.inputs.dockerContextPath ?? application.dockerContextPath ?? "",
    dockerBuildStage: ctx.inputs.dockerBuildStage ?? application.dockerBuildStage ?? "",
    herokuVersion: application.herokuVersion ?? "24",
    railpackVersion: application.railpackVersion ?? "0",
    publishDirectory: application.publishDirectory ?? "",
    isStaticSpa: application.isStaticSpa ?? false,
  };
  return mutate(ctx, body, async () => {
    const result = await ctx.client.post("application.saveBuildType", body);
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result,
    });
  });
}

async function setApplicationEnv(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const env = mergeEnv({
    current: application.env,
    incoming: ctx.inputs.env,
    incomingJson: ctx.inputs.envJson,
    deleteKeys: ctx.inputs.envDeleteKeys,
    mode: ctx.inputs.envMergeMode,
  });
  const body = {
    applicationId: application.applicationId,
    env,
    buildArgs: ctx.inputs.buildArgs ?? application.buildArgs ?? "",
    buildSecrets: ctx.inputs.buildSecrets ?? application.buildSecrets ?? "",
    createEnvFile: ctx.inputs.createEnvFile ?? application.createEnvFile ?? false,
  };
  return mutate(ctx, body, async () => {
    await ctx.client.post("application.saveEnvironment", body);
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result: { envUpdated: true },
    });
  });
}

export async function deployApplication(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const procedure = ctx.inputs.redeploy ? "application.redeploy" : "application.deploy";
  const body = pickDefined({
    applicationId: application.applicationId,
    title: ctx.inputs.title,
    description: ctx.inputs.description,
  });
  return mutate(ctx, { procedure, body }, async () => {
    const previous = deploymentIds(await ctx.client.listApplicationDeployments(application.applicationId));
    await ctx.client.trigger(procedure, body);
    if (!ctx.inputs.wait) {
      return success({
        resourceType: "application",
        resourceId: application.applicationId,
        appName: application.appName,
        result: { triggered: true },
      });
    }
    try {
      const deployment = await waitForNewDeployment({
        client: ctx.client,
        previousIds: previous,
        list: () => ctx.client.listApplicationDeployments(application.applicationId),
        timeoutMs: timeoutMs(ctx.inputs),
        pollIntervalMs: pollMs(ctx.inputs),
        clock: ctx.clock,
        fallbackStatus: async () => (await ctx.client.getApplication(application.applicationId)).applicationStatus,
      });
      if (ctx.inputs.healthUrl) {
        await waitForHealthUrl({
          url: ctx.inputs.healthUrl,
          timeoutMs: ctx.inputs.healthTimeout * 1000,
          pollIntervalMs: pollMs(ctx.inputs),
          clock: ctx.clock,
          expectedStatus: ctx.inputs.healthExpectedStatus,
          fetchImpl: ctx.fetchImpl,
        });
      }
      const domains = await ctx.client.listDomainsForApplication(application.applicationId);
      const host = domains[0]?.host;
      return success({
        resourceType: "application",
        resourceId: application.applicationId,
        appName: application.appName,
        deploymentId: deployment.deploymentId,
        deploymentStatus: deployment.status,
        url: host ? `https://${host}` : undefined,
        result: { deployment },
      });
    } catch (error) {
      const latest = (await ctx.client.listApplicationDeployments(application.applicationId))[0];
      if (latest) {
        const logs = await ctx.client.readDeploymentLogs(latest.deploymentId, ctx.inputs.tail);
        const sanitized = sanitizeDeploymentLogs(logs, inputSecrets(ctx.inputs));
        ctx.log.warning(`Deployment logs for ${latest.deploymentId}:\n${sanitized}`);
      }
      throw error;
    }
  });
}

async function simpleApplicationMutation(ctx: OperationContext, procedure: string): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  return mutate(ctx, { procedure, applicationId: application.applicationId }, async () => {
    const result = await ctx.client.post(procedure, { applicationId: application.applicationId });
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result,
    });
  });
}

async function deleteApplication(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  return mutate(ctx, { applicationId: application.applicationId }, async () => {
    await ctx.client.post("application.delete", { applicationId: application.applicationId });
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result: { deleted: true },
    });
  });
}

async function applicationLogs(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  const logs = await ctx.client.get("application.readLogs", {
    applicationId: application.applicationId,
    tail: ctx.inputs.tail,
    search: ctx.inputs.search,
  });
  return success({
    resourceType: "application",
    resourceId: application.applicationId,
    appName: application.appName,
    result: { logs },
  });
}

async function rollbackApplication(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const rollbackId = requireValue(ctx.inputs.rollbackId, "rollback-id is required");
  return mutate(ctx, { rollbackId }, async () => {
    const result = await ctx.client.post("rollback.rollback", { rollbackId });
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result,
    });
  });
}

async function moveApplication(ctx: OperationContext): Promise<OperationResult> {
  const application = await loadApplication(ctx);
  guardApplication(ctx, application);
  const targetEnvironmentId = requireValue(ctx.inputs.targetEnvironmentId, "target-environment-id is required");
  return mutate(ctx, { applicationId: application.applicationId, targetEnvironmentId }, async () => {
    const result = await ctx.client.post("application.move", {
      applicationId: application.applicationId,
      targetEnvironmentId,
    });
    return success({
      resourceType: "application",
      resourceId: application.applicationId,
      appName: application.appName,
      result,
    });
  });
}

async function loadApplication(ctx: OperationContext): Promise<ApplicationRecord> {
  if (ctx.inputs.applicationId) {
    return ctx.client.getApplication(ctx.inputs.applicationId);
  }
  const application = await resolveApplication(ctx.client, ctx.inputs);
  if (!application) {
    requireApplicationId(ctx);
    throw new ActionError("Application not found");
  }
  return application;
}

function guardApplication(ctx: OperationContext, application: ApplicationRecord): void {
  assertNotProtected(ctx.inputs, {
    applicationId: application.applicationId,
    appName: application.appName,
    name: application.name,
  });
  assertExpectedAppName(ctx.inputs.expectedAppName, application.appName);
}
