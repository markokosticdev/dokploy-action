import * as core from "@actions/core";
import { DokployClient } from "./client/dokploy.js";
import { ActionError } from "./errors.js";
import { upsertPullRequestComment } from "./github/comment.js";
import { writeOutputs } from "./github/outputs.js";
import { writeSummary } from "./github/summary.js";
import { assertDestructiveAllowed } from "./guards/index.js";
import { readInputs } from "./inputs.js";
import { Logger } from "./logger.js";
import { runOperation } from "./operations/index.js";
import { resolveTarget } from "./resolve/index.js";
import { systemClock, type OperationResult } from "./types.js";

export async function run(): Promise<OperationResult> {
  const inputs = readInputs();
  core.setSecret(inputs.apiKey);
  if (inputs.githubToken) {
    core.setSecret(inputs.githubToken);
  }
  if (inputs.databasePassword) {
    core.setSecret(inputs.databasePassword);
  }
  if (inputs.password) {
    core.setSecret(inputs.password);
  }
  if (inputs.dockerPassword) {
    core.setSecret(inputs.dockerPassword);
  }

  const secrets = [
    inputs.apiKey,
    inputs.githubToken,
    inputs.databasePassword,
    inputs.databaseRootPassword,
    inputs.password,
    inputs.dockerPassword,
  ].filter((value): value is string => Boolean(value));
  const log = new Logger(secrets);

  assertDestructiveAllowed(inputs);

  const client = new DokployClient({
    baseUrl: inputs.dokployUrl,
    apiKey: inputs.apiKey,
    requestTimeoutMs: inputs.requestTimeout * 1000,
    retries: inputs.retries,
    allowInsecureHttp: inputs.allowInsecureHttp,
  });

  const target = await resolveTarget(client, inputs);
  const result = await runOperation({
    inputs,
    client,
    log,
    clock: systemClock,
    target,
  });

  await writeOutputs(result, secrets, inputs.outputJson);
  await writeSummary(inputs, result, secrets);
  await upsertPullRequestComment(inputs, result, secrets);

  if (inputs.failOnError && (result.status === "failed" || result.status === "timeout" || result.status === "rolled-back")) {
    throw new ActionError(result.message ?? `Action finished with status ${result.status}`, result.status);
  }

  log.info(`Dokploy action ${inputs.action} finished with status ${result.status}`);
  return result;
}

async function main(): Promise<void> {
  try {
    await run();
  } catch (error) {
    const status =
      error instanceof ActionError ? error.status : "failed";
    core.setOutput("status", status);
    const message = error instanceof Error ? error.message : String(error);
    core.setFailed(message);
  }
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("index.js") || entry.endsWith("index.ts")) {
  void main();
}
