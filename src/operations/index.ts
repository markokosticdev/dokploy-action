import { OPERATIONS, type OperationName } from "./names.js";
import { runAddonOperation } from "./addons.js";
import { runApplicationOperation } from "./application.js";
import { runComposeOperation } from "./compose.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { runDatabaseOperation } from "./database.js";
import { runDeploymentOperation } from "./deployment.js";
import { runDomainOperation } from "./domain.js";
import { runEphemeralCleanup } from "./ephemeral.js";
import { runProjectOperation } from "./project.js";
import type { OperationResult } from "../types.js";

const PROJECT_OPS = new Set<OperationName>([
  "project-list",
  "project-get",
  "project-ensure",
  "project-delete",
  "environment-list",
  "environment-get",
  "environment-ensure",
  "environment-delete",
]);

const COMPOSE_OPS = new Set<OperationName>([
  "compose-get",
  "compose-list",
  "compose-create",
  "compose-ensure",
  "compose-update",
  "compose-set-env",
  "compose-deploy",
  "compose-run-command",
  "compose-start",
  "compose-stop",
  "compose-cancel",
  "compose-destroy",
  "compose-services",
  "compose-logs",
  "compose-move",
]);

const APPLICATION_OPS = new Set<OperationName>([
  "application-get",
  "application-list",
  "application-create",
  "application-ensure",
  "application-update",
  "application-set-source",
  "application-set-build",
  "application-set-env",
  "application-deploy",
  "application-start",
  "application-stop",
  "application-reload",
  "application-cancel",
  "application-delete",
  "application-logs",
  "application-rollback",
  "application-move",
]);

const DATABASE_OPS = new Set<OperationName>([
  "database-get",
  "database-list",
  "database-create",
  "database-ensure",
  "database-deploy",
  "database-start",
  "database-stop",
  "database-reload",
  "database-rebuild",
  "database-set-env",
  "database-set-external-port",
  "database-logs",
  "database-delete",
]);

const DOMAIN_OPS = new Set<OperationName>([
  "domain-list",
  "domain-generate",
  "domain-create",
  "domain-ensure",
  "domain-update",
  "domain-delete",
  "domain-validate",
]);

const DEPLOYMENT_OPS = new Set<OperationName>([
  "deployment-list",
  "deployment-wait",
  "deployment-logs",
  "deployment-queue",
  "rollout-verify",
  "container-list",
  "preview-deployment-list",
  "preview-deployment-redeploy",
  "preview-deployment-delete",
]);

export async function runOperation(ctx: OperationContext): Promise<OperationResult> {
  const action = ctx.inputs.action;
  if (action === "resolve") {
    return success({
      result: ctx.target,
      resourceId:
        ctx.target.composeId ??
        ctx.target.applicationId ??
        ctx.target.databaseId ??
        ctx.target.environmentId ??
        ctx.target.projectId,
      resourceType: ctx.target.composeId
        ? "compose"
        : ctx.target.applicationId
          ? "application"
          : ctx.target.databaseId
            ? "database"
            : ctx.target.environmentId
              ? "environment"
              : "project",
      appName: ctx.target.appName,
    });
  }
  if (action === "ephemeral-cleanup") {
    return runEphemeralCleanup(ctx);
  }
  if (PROJECT_OPS.has(action)) {
    return runProjectOperation(ctx);
  }
  if (COMPOSE_OPS.has(action)) {
    return runComposeOperation(ctx);
  }
  if (APPLICATION_OPS.has(action)) {
    return runApplicationOperation(ctx);
  }
  if (DATABASE_OPS.has(action)) {
    return runDatabaseOperation(ctx);
  }
  if (DOMAIN_OPS.has(action)) {
    return runDomainOperation(ctx);
  }
  if (DEPLOYMENT_OPS.has(action)) {
    return runDeploymentOperation(ctx);
  }
  return runAddonOperation(ctx);
}

export function registeredOperations(): readonly OperationName[] {
  return OPERATIONS;
}
