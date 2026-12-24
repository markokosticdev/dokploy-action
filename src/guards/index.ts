import { ActionError } from "../errors.js";
import type { ActionInputs } from "../inputs.js";

const DESTRUCTIVE_OPERATIONS = new Set([
  "project-delete",
  "environment-delete",
  "compose-destroy",
  "application-delete",
  "database-delete",
  "domain-delete",
  "backup-delete",
  "volume-backup-delete",
  "schedule-delete",
  "redirect-delete",
  "security-delete",
  "mount-delete",
  "port-delete",
  "preview-deployment-delete",
  "ephemeral-cleanup",
]);

const MUTATING_OPERATIONS = new Set([
  ...DESTRUCTIVE_OPERATIONS,
  "project-ensure",
  "environment-ensure",
  "compose-create",
  "compose-ensure",
  "compose-update",
  "compose-set-env",
  "compose-deploy",
  "compose-run-command",
  "compose-start",
  "compose-stop",
  "compose-cancel",
  "compose-move",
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
  "application-rollback",
  "application-move",
  "database-create",
  "database-ensure",
  "database-deploy",
  "database-start",
  "database-stop",
  "database-reload",
  "database-rebuild",
  "database-set-env",
  "database-set-external-port",
  "domain-create",
  "domain-ensure",
  "domain-update",
  "preview-deployment-redeploy",
  "backup-create",
  "backup-update",
  "backup-run",
  "volume-backup-create",
  "volume-backup-update",
  "volume-backup-run",
  "schedule-create",
  "schedule-update",
  "schedule-run",
  "redirect-create",
  "redirect-update",
  "security-create",
  "security-update",
  "mount-create",
  "mount-update",
  "port-create",
  "port-update",
]);

export function isDestructive(operation: string): boolean {
  return DESTRUCTIVE_OPERATIONS.has(operation);
}

export function isMutating(operation: string): boolean {
  return MUTATING_OPERATIONS.has(operation);
}

export function assertDestructiveAllowed(inputs: ActionInputs): void {
  if (!isDestructive(inputs.action)) {
    return;
  }
  if (inputs.dryRun || inputs.confirmDestroy) {
    return;
  }
  throw new ActionError(
    `${inputs.action} is destructive. Set confirm-destroy: true or dry-run: true.`,
  );
}

export function assertNotProtected(inputs: ActionInputs, target: {
  composeId?: string;
  applicationId?: string;
  appName?: string;
  name?: string;
}): void {
  if (!isMutating(inputs.action) && inputs.action !== "api-call") {
    return;
  }
  if (target.composeId && inputs.protectedComposeIds.includes(target.composeId)) {
    throw new ActionError(`Refusing to mutate protected compose id ${target.composeId}`);
  }
  if (target.applicationId && inputs.protectedApplicationIds.includes(target.applicationId)) {
    throw new ActionError(`Refusing to mutate protected application id ${target.applicationId}`);
  }
  const names = [target.appName, target.name].filter((value): value is string => Boolean(value));
  for (const name of names) {
    if (inputs.protectedAppNames.includes(name)) {
      throw new ActionError(`Refusing to mutate protected app name ${name}`);
    }
  }
}

export function assertExpectedAppName(expected: string | undefined, actual: string | undefined): void {
  if (!expected) {
    return;
  }
  if (!actual) {
    throw new ActionError(`expected-app-name is ${expected} but the target has no appName`);
  }
  if (expected !== actual) {
    throw new ActionError(`expected-app-name mismatch: expected ${expected}, found ${actual}`);
  }
}
