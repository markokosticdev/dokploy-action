import { ActionError } from "../errors.js";
import { setEarlyOutputs } from "../github/outputs.js";
import { assertExpectedAppName, assertNotProtected } from "../guards/index.js";
import { requireValue } from "../resolve/index.js";
import type { ComposeRecord, DatabaseType, OperationResult } from "../types.js";
import { parseJsonInput } from "../util/json.js";
import { definedEntries } from "../util/omit.js";
import type { OperationContext } from "./context.js";
import { dryRunResult, success } from "./context.js";

export function guardCompose(ctx: OperationContext, compose: ComposeRecord): void {
  assertNotProtected(ctx.inputs, {
    composeId: compose.composeId,
    appName: compose.appName,
    name: compose.name,
  });
  assertExpectedAppName(ctx.inputs.expectedAppName, compose.appName);
}

export function requireComposeId(ctx: OperationContext): string {
  return requireValue(ctx.target.composeId ?? ctx.inputs.composeId, "compose-id or compose-name is required");
}

export function requireApplicationId(ctx: OperationContext): string {
  return requireValue(
    ctx.target.applicationId ?? ctx.inputs.applicationId,
    "application-id or application-name is required",
  );
}

export function requireEnvironmentId(ctx: OperationContext): string {
  return requireValue(
    ctx.target.environmentId ?? ctx.inputs.environmentId,
    "environment-id or environment-name is required",
  );
}

export function requireProjectId(ctx: OperationContext): string {
  return requireValue(ctx.target.projectId ?? ctx.inputs.projectId, "project-id or project-name is required");
}

export function requireDatabase(ctx: OperationContext): { type: DatabaseType; id: string } {
  const type = requireValue(ctx.inputs.databaseType ?? ctx.target.databaseType, "database-type is required");
  const id = requireValue(ctx.target.databaseId ?? ctx.inputs.databaseId, "database-id or database-name is required");
  return { type, id };
}

export function payloadObject(ctx: OperationContext): Record<string, unknown> {
  if (!ctx.inputs.payload) {
    return {};
  }
  const parsed = parseJsonInput(ctx.inputs.payload, "payload");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ActionError("payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export async function mutate(
  ctx: OperationContext,
  planned: unknown,
  execute: () => Promise<OperationResult>,
): Promise<OperationResult> {
  if (ctx.inputs.dryRun) {
    return dryRunResult(ctx.inputs.action, planned);
  }
  return execute();
}

export function createdResult(
  resourceType: OperationResult["resourceType"],
  resourceId: string,
  result: unknown,
  appName?: string,
): OperationResult {
  setEarlyOutputs({ resourceId, resourceType, appName });
  return success({ resourceType, resourceId, appName, result });
}

export function pickDefined(input: Record<string, unknown>): Record<string, unknown> {
  return definedEntries(input);
}
