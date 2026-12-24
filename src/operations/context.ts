import type { DokployClient } from "../client/dokploy.js";
import type { ActionInputs } from "../inputs.js";
import type { Logger } from "../logger.js";
import type { Clock, OperationResult, ResolvedTarget } from "../types.js";

export interface OperationContext {
  inputs: ActionInputs;
  client: DokployClient;
  log: Logger;
  clock: Clock;
  target: ResolvedTarget;
  fetchImpl?: typeof fetch;
}

export function success(partial: Omit<OperationResult, "status"> & { status?: OperationResult["status"] }): OperationResult {
  return {
    status: partial.status ?? "success",
    result: partial.result ?? {},
    resourceId: partial.resourceId,
    resourceType: partial.resourceType,
    appName: partial.appName,
    deploymentId: partial.deploymentId,
    deploymentStatus: partial.deploymentStatus,
    url: partial.url,
    host: partial.host,
    created: partial.created,
    message: partial.message,
  };
}

export function skipped(message: string, result: unknown = {}): OperationResult {
  return {
    status: "skipped",
    result,
    message,
  };
}

export function dryRunResult(action: string, planned: unknown): OperationResult {
  return {
    status: "dry-run",
    result: { action, planned },
    message: `Dry-run: ${action} was not executed.`,
  };
}

export function timeoutMs(inputs: ActionInputs): number {
  return inputs.waitTimeout * 1000;
}

export function healthTimeoutMs(inputs: ActionInputs): number {
  return inputs.healthTimeout * 1000;
}

export function pollMs(inputs: ActionInputs): number {
  return Math.max(1, inputs.pollInterval) * 1000;
}

export function inputSecrets(inputs: ActionInputs): string[] {
  return [
    inputs.apiKey,
    inputs.githubToken,
    inputs.databasePassword,
    inputs.databaseRootPassword,
    inputs.password,
    inputs.dockerPassword,
  ].filter((value): value is string => Boolean(value));
}
