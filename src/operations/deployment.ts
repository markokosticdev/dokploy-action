import { ActionError } from "../errors.js";
import { requireValue } from "../resolve/index.js";
import type { OperationResult } from "../types.js";
import { waitForDeploymentId } from "../wait/deployment.js";
import { snapshotSwarm, waitForSwarmRollout } from "../wait/swarm.js";
import type { OperationContext } from "./context.js";
import { pollMs, success, timeoutMs } from "./context.js";
import { mutate } from "./helpers.js";

export async function runDeploymentOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "deployment-list":
      return listDeployments(ctx);
    case "deployment-wait":
      return waitDeployment(ctx);
    case "deployment-logs":
      return deploymentLogs(ctx);
    case "deployment-queue":
      return success({ resourceType: "deployment", result: await ctx.client.get("deployment.queueList") });
    case "rollout-verify":
      return verifyRollout(ctx);
    case "container-list":
      return containerList(ctx);
    case "preview-deployment-list": {
      const applicationId = requireValue(
        ctx.target.applicationId ?? ctx.inputs.applicationId,
        "application-id is required",
      );
      return success({
        resourceType: "preview-deployment",
        resourceId: applicationId,
        result: await ctx.client.get("previewDeployment.all", { applicationId }),
      });
    }
    case "preview-deployment-redeploy": {
      const previewDeploymentId = requireValue(ctx.inputs.previewDeploymentId, "preview-deployment-id is required");
      return mutate(ctx, { previewDeploymentId }, async () => {
        const result = await ctx.client.trigger("previewDeployment.redeploy", {
          previewDeploymentId,
          title: ctx.inputs.title,
          description: ctx.inputs.description,
        });
        return success({ resourceType: "preview-deployment", resourceId: previewDeploymentId, result });
      });
    }
    case "preview-deployment-delete": {
      const previewDeploymentId = requireValue(ctx.inputs.previewDeploymentId, "preview-deployment-id is required");
      return mutate(ctx, { previewDeploymentId }, async () => {
        await ctx.client.post("previewDeployment.delete", { previewDeploymentId });
        return success({
          resourceType: "preview-deployment",
          resourceId: previewDeploymentId,
          result: { deleted: true },
        });
      });
    }
    default:
      throw new Error(`Unsupported deployment operation ${ctx.inputs.action}`);
  }
}

async function listDeployments(ctx: OperationContext): Promise<OperationResult> {
  if (ctx.target.composeId ?? ctx.inputs.composeId) {
    const composeId = ctx.target.composeId ?? ctx.inputs.composeId ?? "";
    return success({
      resourceType: "deployment",
      resourceId: composeId,
      result: await ctx.client.listComposeDeployments(composeId),
    });
  }
  if (ctx.target.applicationId ?? ctx.inputs.applicationId) {
    const applicationId = ctx.target.applicationId ?? ctx.inputs.applicationId ?? "";
    return success({
      resourceType: "deployment",
      resourceId: applicationId,
      result: await ctx.client.listApplicationDeployments(applicationId),
    });
  }
  throw new ActionError("deployment-list requires a compose or application target");
}

async function waitDeployment(ctx: OperationContext): Promise<OperationResult> {
  const deploymentId = requireValue(ctx.inputs.deploymentId, "deployment-id is required");
  const list = async () => {
    if (ctx.target.composeId ?? ctx.inputs.composeId) {
      return ctx.client.listComposeDeployments(ctx.target.composeId ?? ctx.inputs.composeId ?? "");
    }
    if (ctx.target.applicationId ?? ctx.inputs.applicationId) {
      return ctx.client.listApplicationDeployments(ctx.target.applicationId ?? ctx.inputs.applicationId ?? "");
    }
    throw new ActionError("deployment-wait requires a compose or application target");
  };
  const deployment = await waitForDeploymentId({
    client: ctx.client,
    deploymentId,
    list,
    timeoutMs: timeoutMs(ctx.inputs),
    pollIntervalMs: pollMs(ctx.inputs),
    clock: ctx.clock,
  });
  return success({
    resourceType: "deployment",
    resourceId: deploymentId,
    deploymentId,
    deploymentStatus: deployment.status,
    result: deployment,
  });
}

async function deploymentLogs(ctx: OperationContext): Promise<OperationResult> {
  const deploymentId = requireValue(ctx.inputs.deploymentId, "deployment-id is required");
  const logs = await ctx.client.readDeploymentLogs(deploymentId, ctx.inputs.tail);
  return success({ resourceType: "deployment", resourceId: deploymentId, deploymentId, result: { logs } });
}

async function verifyRollout(ctx: OperationContext): Promise<OperationResult> {
  const appName = requireValue(ctx.inputs.appName ?? ctx.target.appName, "app-name is required");
  const previous = await snapshotSwarm(ctx.client, appName, ctx.inputs.serverId ?? ctx.target.serverId, {
    swarmServices: ctx.inputs.swarmServices,
    verification: ctx.inputs.rolloutVerification,
    log: ctx.log,
  });
  const containers = await waitForSwarmRollout({
    client: ctx.client,
    appName,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
    previous,
    expectedImage: ctx.inputs.expectedImage,
    expectedImageServices: ctx.inputs.expectedImageServices,
    swarmServices: ctx.inputs.swarmServices,
    verification: ctx.inputs.rolloutVerification,
    requireProgress: false,
    stableSeconds: ctx.inputs.rolloutStableSeconds,
    timeoutMs: timeoutMs(ctx.inputs),
    pollIntervalMs: pollMs(ctx.inputs),
    clock: ctx.clock,
  });
  return success({
    resourceType: "compose",
    appName,
    result: { previous, containers },
  });
}

async function containerList(ctx: OperationContext): Promise<OperationResult> {
  const appName = requireValue(ctx.inputs.appName ?? ctx.target.appName, "app-name is required");
  const stack = await ctx.client.listStackContainers(appName, ctx.inputs.serverId ?? ctx.target.serverId);
  const matched =
    stack.length > 0
      ? stack
      : await ctx.client.listMatchingContainers(appName, undefined, ctx.inputs.serverId ?? ctx.target.serverId);
  return success({ resourceType: "compose", appName, result: matched });
}
