import * as core from "@actions/core";
import { stringifyRedacted } from "../client/redact.js";
import type { ActionInputs } from "../inputs.js";
import type { OperationResult } from "../types.js";

export async function writeSummary(
  inputs: ActionInputs,
  result: OperationResult,
  secrets: string[],
): Promise<void> {
  if (!inputs.summary) {
    return;
  }
  const summary = core.summary
    .addHeading(`Dokploy ${inputs.action}`, 2)
    .addTable([
      [
        { data: "Field", header: true },
        { data: "Value", header: true },
      ],
      ["Status", result.status],
      ["Resource", `${result.resourceType ?? ""} ${result.resourceId ?? ""}`.trim()],
      ["App name", result.appName ?? ""],
      ["Deployment", result.deploymentId ?? ""],
      ["Deployment status", result.deploymentStatus ?? ""],
      ["URL", result.url ?? ""],
    ]);

  if (result.message) {
    summary.addRaw(`\n${result.message}\n`);
  }
  const excerpt = logExcerpt(result.result);
  if (excerpt) {
    summary.addHeading("Logs", 3).addCodeBlock(excerpt, "text");
  }
  summary.addHeading("Result", 3).addCodeBlock(stringifyRedacted(result.result ?? {}, secrets), "json");
  await summary.write();
}

function logExcerpt(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || !("logs" in result)) {
    return undefined;
  }
  const logs = (result as { logs?: unknown }).logs;
  if (typeof logs !== "string" || logs.trim() === "") {
    return undefined;
  }
  const lines = logs.split(/\r?\n/);
  return lines.slice(-40).join("\n");
}
