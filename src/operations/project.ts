import { resolveEnvironment, resolveProject, requireValue } from "../resolve/index.js";
import type { OperationResult } from "../types.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { asId } from "../util/id.js";
import { createdResult, mutate, requireProjectId } from "./helpers.js";

export async function runProjectOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "project-list":
      return success({ resourceType: "project", result: await ctx.client.listProjects() });
    case "project-get": {
      const project = requireValue(await resolveProject(ctx.client, ctx.inputs), "Project not found");
      return success({
        resourceType: "project",
        resourceId: project.projectId,
        result: project,
      });
    }
    case "project-ensure":
      return ensureProject(ctx);
    case "project-delete":
      return deleteProject(ctx);
    case "environment-list": {
      const projectId = requireProjectId(ctx);
      return success({
        resourceType: "environment",
        resourceId: projectId,
        result: await ctx.client.listEnvironments(projectId),
      });
    }
    case "environment-get": {
      const environment = requireValue(await resolveEnvironment(ctx.client, ctx.inputs), "Environment not found");
      return success({
        resourceType: "environment",
        resourceId: environment.environmentId,
        result: environment,
      });
    }
    case "environment-ensure":
      return ensureEnvironment(ctx);
    case "environment-delete":
      return deleteEnvironment(ctx);
    default:
      throw new Error(`Unsupported project operation ${ctx.inputs.action}`);
  }
}

async function ensureProject(ctx: OperationContext): Promise<OperationResult> {
  const existing = await resolveProject(ctx.client, ctx.inputs);
  if (existing) {
    return success({
      resourceType: "project",
      resourceId: existing.projectId,
      result: existing,
      message: "Project already exists",
    });
  }
  const name = requireValue(ctx.inputs.projectName ?? ctx.inputs.name, "project-name is required to create a project");
  return mutate(ctx, { name, description: ctx.inputs.description }, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("project.create", {
      name,
      description: ctx.inputs.description,
      env: ctx.inputs.env,
    });
    const projectId = asId(created.projectId);
    return createdResult("project", projectId, created);
  });
}

async function deleteProject(ctx: OperationContext): Promise<OperationResult> {
  const project = requireValue(await resolveProject(ctx.client, ctx.inputs), "Project not found");
  return mutate(ctx, { projectId: project.projectId }, async () => {
    await ctx.client.post("project.remove", { projectId: project.projectId });
    return success({ resourceType: "project", resourceId: project.projectId, result: { deleted: true } });
  });
}

async function ensureEnvironment(ctx: OperationContext): Promise<OperationResult> {
  const existing = await resolveEnvironment(ctx.client, ctx.inputs);
  if (existing) {
    return success({
      resourceType: "environment",
      resourceId: existing.environmentId,
      result: existing,
      message: "Environment already exists",
    });
  }
  const projectId = requireProjectId(ctx);
  const name = requireValue(
    ctx.inputs.environmentName ?? ctx.inputs.name,
    "environment-name is required to create an environment",
  );
  return mutate(ctx, { projectId, name }, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("environment.create", {
      projectId,
      name,
      description: ctx.inputs.description,
    });
    return createdResult("environment", asId(created.environmentId), created);
  });
}

async function deleteEnvironment(ctx: OperationContext): Promise<OperationResult> {
  const environment = requireValue(await resolveEnvironment(ctx.client, ctx.inputs), "Environment not found");
  return mutate(ctx, { environmentId: environment.environmentId }, async () => {
    await ctx.client.post("environment.remove", { environmentId: environment.environmentId });
    return success({
      resourceType: "environment",
      resourceId: environment.environmentId,
      result: { deleted: true },
    });
  });
}
