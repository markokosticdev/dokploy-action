import * as core from "@actions/core";
import { stringifyRedacted } from "../client/redact.js";
import type { OperationResult } from "../types.js";

export function writeOutputs(
  result: OperationResult,
  secrets: string[],
  emitResult: boolean,
): void {
  core.setOutput("status", result.status);
  core.setOutput("resource-id", result.resourceId ?? "");
  core.setOutput("resource-type", result.resourceType ?? "");
  core.setOutput("app-name", result.appName ?? "");
  core.setOutput("deployment-id", result.deploymentId ?? "");
  core.setOutput("deployment-status", result.deploymentStatus ?? "");
  core.setOutput("url", result.url ?? "");
  core.setOutput("host", result.host ?? "");
  core.setOutput("created", result.created === undefined ? "" : String(result.created));
  if (emitResult) {
    core.setOutput("result", stringifyRedacted(result.result ?? {}, secrets));
  } else {
    core.setOutput("result", "");
  }
}

export function setEarlyOutputs(fields: {
  resourceId?: string;
  resourceType?: string;
  appName?: string;
}): void {
  if (fields.resourceId) {
    core.setOutput("resource-id", fields.resourceId);
  }
  if (fields.resourceType) {
    core.setOutput("resource-type", fields.resourceType);
  }
  if (fields.appName) {
    core.setOutput("app-name", fields.appName);
  }
}
