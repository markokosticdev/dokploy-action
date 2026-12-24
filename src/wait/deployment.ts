import type { DokployClient } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { Clock, DeploymentRecord } from "../types.js";

const SUCCESS = new Set(["done", "success", "successful"]);
const FAILURE = new Set(["error", "failed", "failure"]);
const RUNNING = new Set(["running", "idle", "queued", "pending"]);

export async function waitForNewDeployment(options: {
  client: DokployClient;
  previousIds: Set<string>;
  list: () => Promise<DeploymentRecord[]>;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  fallbackStatus?: () => Promise<string | undefined>;
}): Promise<DeploymentRecord> {
  const deadline = options.clock.now() + options.timeoutMs;
  let seen: DeploymentRecord | undefined;

  while (options.clock.now() <= deadline) {
    const deployments = await options.list();
    const created = deployments
      .filter((deployment) => !options.previousIds.has(deployment.deploymentId))
      .sort(compareCreatedDesc);
    if (created[0]) {
      seen = created[0];
      const status = (seen.status ?? "").toLowerCase();
      if (SUCCESS.has(status)) {
        return seen;
      }
      if (FAILURE.has(status)) {
        throw new ActionError(`Deployment ${seen.deploymentId} failed`, "failed", seen);
      }
    } else if (options.fallbackStatus) {
      const fallback = (await options.fallbackStatus())?.toLowerCase();
      if (fallback && SUCCESS.has(fallback) && seen === undefined) {
        const latest = deployments.sort(compareCreatedDesc)[0];
        if (latest) {
          return latest;
        }
      }
      if (fallback && FAILURE.has(fallback)) {
        throw new ActionError("Deployment failed according to resource status");
      }
      if (fallback && RUNNING.has(fallback)) {
        // keep polling
      }
    }
    await options.clock.sleep(options.pollIntervalMs);
    const refreshed = created[0] ? deployments.find((item) => item.deploymentId === created[0]?.deploymentId) : undefined;
    if (refreshed) {
      seen = refreshed;
    }
  }

  throw new ActionError("Timed out waiting for deployment", "timeout", seen);
}

export async function waitForDeploymentId(options: {
  client: DokployClient;
  deploymentId: string;
  list: () => Promise<DeploymentRecord[]>;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
}): Promise<DeploymentRecord> {
  const deadline = options.clock.now() + options.timeoutMs;
  while (options.clock.now() <= deadline) {
    const deployments = await options.list();
    const match = deployments.find((item) => item.deploymentId === options.deploymentId);
    if (match) {
      const status = (match.status ?? "").toLowerCase();
      if (SUCCESS.has(status)) {
        return match;
      }
      if (FAILURE.has(status)) {
        throw new ActionError(`Deployment ${match.deploymentId} failed`, "failed", match);
      }
    }
    await options.clock.sleep(options.pollIntervalMs);
  }
  throw new ActionError(`Timed out waiting for deployment ${options.deploymentId}`, "timeout");
}

function compareCreatedDesc(left: DeploymentRecord, right: DeploymentRecord): number {
  return Date.parse(right.createdAt ?? "") - Date.parse(left.createdAt ?? "");
}

export function deploymentIds(deployments: DeploymentRecord[]): Set<string> {
  return new Set(deployments.map((item) => item.deploymentId));
}

export function isSuccessStatus(status: string | undefined): boolean {
  return SUCCESS.has((status ?? "").toLowerCase());
}
