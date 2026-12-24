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
  summary.addHeading("Result", 3).addCodeBlock(stringifyRedacted(result.result ?? {}, secrets), "json");
  await summary.write();
}
