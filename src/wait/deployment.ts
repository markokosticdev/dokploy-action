import type { DokployClient } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { Clock, DeploymentRecord } from "../types.js";
import { isFailFastPollError, isTransientPollError, resolveDeadline } from "./poll.js";

const SUCCESS = new Set(["done", "success", "successful"]);
const FAILURE = new Set(["error", "failed", "failure"]);

export async function waitForNewDeployment(options: {
  client: DokployClient;
  previousIds: Set<string>;
  list: () => Promise<DeploymentRecord[]>;
  timeoutMs: number;
  pollIntervalMs: number;
  clock: Clock;
  deadline?: number;
  fallbackStatus?: () => Promise<string | undefined>;
  fallbackSuccess?: string[];
  fallbackFailure?: string[];
}): Promise<DeploymentRecord> {
  const deadline = resolveDeadline(options.clock, options.timeoutMs, options.deadline);
  const fallbackSuccess = new Set(
    (options.fallbackSuccess ?? ["done", "success", "successful"]).map((item) => item.toLowerCase()),
  );
  const fallbackFailure = new Set(
    (options.fallbackFailure ?? ["error", "failed", "failure"]).map((item) => item.toLowerCase()),
  );
  let seen: DeploymentRecord | undefined;
  let sawProgress = false;

  while (options.clock.now() <= deadline) {
    try {
      const deployments = await options.list();
      const created = deployments
        .filter((deployment) => !options.previousIds.has(deployment.deploymentId))
        .sort(compareCreatedDesc);
      if (created[0]) {
        seen = created[0];
        sawProgress = true;
        const status = (seen.status ?? "").toLowerCase();
        if (SUCCESS.has(status)) {
          return seen;
        }
        if (FAILURE.has(status)) {
          throw new ActionError(`Deployment ${seen.deploymentId} failed`, "failed", seen);
        }
      } else if (options.fallbackStatus) {
        const fallback = (await options.fallbackStatus())?.toLowerCase();
        // Only `running` proves this deploy started. A leftover `error` from the
        // previous deploy must not count as progress or as a new failure.
        if (fallback === "running") {
          sawProgress = true;
        }
        if (fallback && fallbackFailure.has(fallback) && sawProgress) {
          throw new ActionError("Deployment failed according to resource status");
        }
        if (fallback && fallbackSuccess.has(fallback) && sawProgress) {
          return {
            deploymentId: seen?.deploymentId ?? "",
            status: fallback,
          };
        }
      }
    } catch (error) {
      if (error instanceof ActionError && error.status === "failed" && !isTransientPollError(error)) {
        throw error;
      }
      if (isFailFastPollError(error) || !isTransientPollError(error)) {
        throw error;
      }
    }
    await options.clock.sleep(options.pollIntervalMs);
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
  deadline?: number;
}): Promise<DeploymentRecord> {
  const deadline = resolveDeadline(options.clock, options.timeoutMs, options.deadline);
  while (options.clock.now() <= deadline) {
    try {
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
    } catch (error) {
      if (error instanceof ActionError && error.status === "failed" && !isTransientPollError(error)) {
        throw error;
      }
      if (isFailFastPollError(error) || !isTransientPollError(error)) {
        throw error;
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
