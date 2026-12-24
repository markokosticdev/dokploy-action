import { ActionError } from "../errors.js";
import { asId } from "../util/id.js";
import { requireValue } from "../resolve/index.js";
import type { OperationResult } from "../types.js";
import { parseJsonInput } from "../util/json.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { createdResult, mutate, payloadObject, pickDefined } from "./helpers.js";

export async function runAddonOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "backup-list":
    case "backup-get":
    case "backup-create":
    case "backup-update":
    case "backup-delete":
    case "backup-run":
    case "backup-files":
      return backupOps(ctx);
    case "volume-backup-list":
    case "volume-backup-get":
    case "volume-backup-create":
    case "volume-backup-update":
    case "volume-backup-delete":
    case "volume-backup-run":
      return volumeBackupOps(ctx);
    case "destination-list":
      return success({ resourceType: "destination", result: await ctx.client.get("destination.all") });
    case "destination-test":
      return mutate(ctx, payloadObject(ctx), async () =>
        success({ resourceType: "destination", result: await ctx.client.post("destination.testConnection", payloadObject(ctx)) }),
      );
    case "schedule-list":
    case "schedule-get":
    case "schedule-create":
    case "schedule-update":
    case "schedule-delete":
    case "schedule-run":
      return scheduleOps(ctx);
    case "redirect-list":
    case "redirect-get":
    case "redirect-create":
    case "redirect-update":
    case "redirect-delete":
      return redirectOps(ctx);
    case "security-list":
    case "security-get":
    case "security-create":
    case "security-update":
    case "security-delete":
      return securityOps(ctx);
    case "mount-list":
    case "mount-get":
    case "mount-create":
    case "mount-update":
    case "mount-delete":
      return mountOps(ctx);
    case "port-get":
    case "port-create":
    case "port-update":
    case "port-delete":
      return portOps(ctx);
    case "registry-list":
      return success({ resourceType: "registry", result: await ctx.client.get("registry.all") });
    case "registry-test":
      return registryTest(ctx);
    case "certificate-list":
      return success({ resourceType: "certificate", result: await ctx.client.get("certificates.all") });
    case "server-list":
      return success({ resourceType: "server", result: await ctx.client.get("server.all") });
    case "server-get": {
      const serverId = requireValue(ctx.inputs.serverId, "server-id is required");
      return success({ resourceType: "server", resourceId: serverId, result: await ctx.client.get("server.one", { serverId }) });
    }
    case "dokploy-health":
      return success({ resourceType: "dokploy", result: await ctx.client.get("settings.health") });
    case "api-call":
      return apiCall(ctx);
    default:
      throw new Error(`Unsupported add-on operation ${ctx.inputs.action}`);
  }
}

async function backupOps(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "backup-get": {
      const backupId = requireValue(ctx.inputs.backupId, "backup-id is required");
      return success({ resourceType: "backup", resourceId: backupId, result: await ctx.client.get("backup.one", { backupId }) });
    }
    case "backup-list": {
      if (ctx.inputs.backupId) {
        return success({
          resourceType: "backup",
          resourceId: ctx.inputs.backupId,
          result: await ctx.client.get("backup.one", { backupId: ctx.inputs.backupId }),
        });
      }
      const destinationId = requireValue(ctx.inputs.destinationId, "destination-id or backup-id is required");
      return success({
        resourceType: "backup",
        result: await ctx.client.get("backup.listBackupFiles", {
          destinationId,
          search: ctx.inputs.search ?? "",
          serverId: ctx.inputs.serverId,
        }),
      });
    }
    case "backup-create": {
      const body = pickDefined({
        schedule: requireValue(ctx.inputs.schedule ?? ctx.inputs.cronExpression, "schedule is required"),
        prefix: requireValue(ctx.inputs.prefix, "prefix is required"),
        destinationId: requireValue(ctx.inputs.destinationId, "destination-id is required"),
        database: ctx.inputs.backupDatabase ?? ctx.inputs.databaseNameValue ?? "",
        databaseType: ctx.inputs.databaseType ?? "postgres",
        postgresId: ctx.inputs.databaseType === "postgres" ? ctx.inputs.databaseId ?? ctx.target.databaseId : undefined,
        mysqlId: ctx.inputs.databaseType === "mysql" ? ctx.inputs.databaseId ?? ctx.target.databaseId : undefined,
        mariadbId: ctx.inputs.databaseType === "mariadb" ? ctx.inputs.databaseId ?? ctx.target.databaseId : undefined,
        mongoId: ctx.inputs.databaseType === "mongo" ? ctx.inputs.databaseId ?? ctx.target.databaseId : undefined,
        libsqlId: ctx.inputs.databaseType === "libsql" ? ctx.inputs.databaseId ?? ctx.target.databaseId : undefined,
        composeId: ctx.target.composeId ?? ctx.inputs.composeId,
        serviceName: ctx.inputs.serviceName,
        backupType: ctx.inputs.composeId || ctx.target.composeId ? "compose" : "database",
        keepLatestCount: ctx.inputs.keepLatestCount,
        enabled: ctx.inputs.enabled ?? true,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("backup.create", body);
        return createdResult("backup", asId(created.backupId), created);
      });
    }
    case "backup-update": {
      const body = pickDefined({
        backupId: requireValue(ctx.inputs.backupId, "backup-id is required"),
        schedule: ctx.inputs.schedule ?? ctx.inputs.cronExpression,
        prefix: ctx.inputs.prefix,
        destinationId: ctx.inputs.destinationId,
        enabled: ctx.inputs.enabled,
        keepLatestCount: ctx.inputs.keepLatestCount,
        database: ctx.inputs.backupDatabase,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "backup",
          resourceId: String(body.backupId),
          result: await ctx.client.post("backup.update", body),
        }),
      );
    }
    case "backup-delete": {
      const backupId = requireValue(ctx.inputs.backupId, "backup-id is required");
      return mutate(ctx, { backupId }, async () => {
        await ctx.client.post("backup.remove", { backupId });
        return success({ resourceType: "backup", resourceId: backupId, result: { deleted: true } });
      });
    }
    case "backup-run": {
      const backupId = requireValue(ctx.inputs.backupId, "backup-id is required");
      const procedure = manualBackupProcedure(ctx);
      return mutate(ctx, { procedure, backupId }, async () => {
        const result = await ctx.client.trigger(procedure, { backupId });
        return success({ resourceType: "backup", resourceId: backupId, result });
      });
    }
    case "backup-files": {
      const destinationId = requireValue(ctx.inputs.destinationId, "destination-id is required");
      return success({
        resourceType: "backup",
        result: await ctx.client.get("backup.listBackupFiles", {
          destinationId,
          search: ctx.inputs.search ?? "",
          serverId: ctx.inputs.serverId,
        }),
      });
    }
    default:
      throw new Error(`Unsupported backup operation ${ctx.inputs.action}`);
  }
}

function manualBackupProcedure(ctx: OperationContext): string {
  if (ctx.inputs.composeId || ctx.target.composeId) {
    return "backup.manualBackupCompose";
  }
  switch (ctx.inputs.databaseType) {
    case "mysql":
      return "backup.manualBackupMySql";
    case "mariadb":
      return "backup.manualBackupMariadb";
    case "mongo":
      return "backup.manualBackupMongo";
    case "libsql":
      return "backup.manualBackupLibsql";
    case "postgres":
    case undefined:
      return "backup.manualBackupPostgres";
    case "redis":
      throw new ActionError("Dokploy database backups do not include redis; use a volume backup instead");
    default: {
      const exhaustive: never = ctx.inputs.databaseType;
      throw new ActionError(`Unsupported database type ${String(exhaustive)}`);
    }
  }
}

async function volumeBackupOps(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "volume-backup-list": {
      const id = requireValue(
        ctx.inputs.composeId ??
          ctx.target.composeId ??
          ctx.inputs.applicationId ??
          ctx.target.applicationId ??
          ctx.inputs.databaseId ??
          ctx.target.databaseId,
        "A service id is required to list volume backups",
      );
      const volumeBackupType = ctx.inputs.composeId || ctx.target.composeId
        ? "compose"
        : ctx.inputs.databaseType ?? "application";
      return success({
        resourceType: "volume-backup",
        result: await ctx.client.get("volumeBackups.list", { id, volumeBackupType }),
      });
    }
    case "volume-backup-get": {
      const volumeBackupId = requireValue(ctx.inputs.volumeBackupId, "volume-backup-id is required");
      return success({
        resourceType: "volume-backup",
        resourceId: volumeBackupId,
        result: await ctx.client.get("volumeBackups.one", { volumeBackupId }),
      });
    }
    case "volume-backup-create": {
      const body = pickDefined({
        name: requireValue(ctx.inputs.name, "name is required"),
        volumeName: requireValue(ctx.inputs.volumeName, "volume-name is required"),
        prefix: requireValue(ctx.inputs.prefix, "prefix is required"),
        cronExpression: requireValue(ctx.inputs.cronExpression ?? ctx.inputs.schedule, "cron-expression is required"),
        destinationId: requireValue(ctx.inputs.destinationId, "destination-id is required"),
        composeId: ctx.target.composeId ?? ctx.inputs.composeId,
        applicationId: ctx.target.applicationId ?? ctx.inputs.applicationId,
        serviceName: ctx.inputs.serviceName,
        appName: ctx.inputs.appName ?? ctx.target.appName,
        keepLatestCount: ctx.inputs.keepLatestCount,
        enabled: ctx.inputs.enabled ?? true,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("volumeBackups.create", body);
        return createdResult("volume-backup", asId(created.volumeBackupId), created);
      });
    }
    case "volume-backup-update": {
      const body = pickDefined({
        volumeBackupId: requireValue(ctx.inputs.volumeBackupId, "volume-backup-id is required"),
        name: ctx.inputs.name,
        volumeName: ctx.inputs.volumeName,
        prefix: ctx.inputs.prefix,
        cronExpression: ctx.inputs.cronExpression ?? ctx.inputs.schedule,
        destinationId: ctx.inputs.destinationId,
        enabled: ctx.inputs.enabled,
        keepLatestCount: ctx.inputs.keepLatestCount,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "volume-backup",
          resourceId: String(body.volumeBackupId),
          result: await ctx.client.post("volumeBackups.update", body),
        }),
      );
    }
    case "volume-backup-delete": {
      const volumeBackupId = requireValue(ctx.inputs.volumeBackupId, "volume-backup-id is required");
      return mutate(ctx, { volumeBackupId }, async () => {
        await ctx.client.post("volumeBackups.delete", { volumeBackupId });
        return success({ resourceType: "volume-backup", resourceId: volumeBackupId, result: { deleted: true } });
      });
    }
    case "volume-backup-run": {
      const volumeBackupId = requireValue(ctx.inputs.volumeBackupId, "volume-backup-id is required");
      return mutate(ctx, { volumeBackupId }, async () => {
        const result = await ctx.client.trigger("volumeBackups.runManually", { volumeBackupId });
        return success({ resourceType: "volume-backup", resourceId: volumeBackupId, result });
      });
    }
    default:
      throw new Error(`Unsupported volume backup operation ${ctx.inputs.action}`);
  }
}

async function scheduleOps(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "schedule-list": {
      const id = requireValue(
        ctx.inputs.composeId ?? ctx.target.composeId ?? ctx.inputs.applicationId ?? ctx.target.applicationId ?? ctx.inputs.serverId,
        "compose-id, application-id, or server-id is required",
      );
      const scheduleType =
        ctx.inputs.scheduleType ??
        (ctx.inputs.composeId || ctx.target.composeId ? "compose" : ctx.inputs.applicationId || ctx.target.applicationId ? "application" : "server");
      return success({
        resourceType: "schedule",
        result: await ctx.client.get("schedule.list", { id, scheduleType }),
      });
    }
    case "schedule-get": {
      const scheduleId = requireValue(ctx.inputs.scheduleId, "schedule-id is required");
      return success({
        resourceType: "schedule",
        resourceId: scheduleId,
        result: await ctx.client.get("schedule.one", { scheduleId }),
      });
    }
    case "schedule-create": {
      const body = pickDefined({
        name: requireValue(ctx.inputs.name, "name is required"),
        cronExpression: requireValue(ctx.inputs.cronExpression ?? ctx.inputs.schedule, "cron-expression is required"),
        command: requireValue(ctx.inputs.command, "command is required"),
        scheduleType: ctx.inputs.scheduleType ?? "compose",
        composeId: ctx.target.composeId ?? ctx.inputs.composeId,
        applicationId: ctx.target.applicationId ?? ctx.inputs.applicationId,
        serverId: ctx.inputs.serverId,
        serviceName: ctx.inputs.serviceName,
        appName: ctx.inputs.appName ?? ctx.target.appName,
        shellType: ctx.inputs.shellType,
        enabled: ctx.inputs.enabled ?? true,
        description: ctx.inputs.description,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("schedule.create", body);
        return createdResult("schedule", asId(created.scheduleId), created);
      });
    }
    case "schedule-update": {
      const body = pickDefined({
        scheduleId: requireValue(ctx.inputs.scheduleId, "schedule-id is required"),
        name: requireValue(ctx.inputs.name, "name is required"),
        cronExpression: ctx.inputs.cronExpression ?? ctx.inputs.schedule,
        command: ctx.inputs.command,
        enabled: ctx.inputs.enabled,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "schedule",
          resourceId: String(body.scheduleId),
          result: await ctx.client.post("schedule.update", body),
        }),
      );
    }
    case "schedule-delete": {
      const scheduleId = requireValue(ctx.inputs.scheduleId, "schedule-id is required");
      return mutate(ctx, { scheduleId }, async () => {
        await ctx.client.post("schedule.delete", { scheduleId });
        return success({ resourceType: "schedule", resourceId: scheduleId, result: { deleted: true } });
      });
    }
    case "schedule-run": {
      const scheduleId = requireValue(ctx.inputs.scheduleId, "schedule-id is required");
      return mutate(ctx, { scheduleId }, async () => {
        const result = await ctx.client.trigger("schedule.runManually", { scheduleId });
        return success({ resourceType: "schedule", resourceId: scheduleId, result });
      });
    }
    default:
      throw new Error(`Unsupported schedule operation ${ctx.inputs.action}`);
  }
}

async function redirectOps(ctx: OperationContext): Promise<OperationResult> {
  const applicationId = ctx.target.applicationId ?? ctx.inputs.applicationId;
  switch (ctx.inputs.action) {
    case "redirect-list":
    case "redirect-get": {
      if (ctx.inputs.redirectId) {
        return success({
          resourceType: "redirect",
          resourceId: ctx.inputs.redirectId,
          result: await ctx.client.get("redirects.one", { redirectId: ctx.inputs.redirectId }),
        });
      }
      const application = await ctx.client.getApplication(requireValue(applicationId, "application-id is required"));
      return success({ resourceType: "redirect", resourceId: application.applicationId, result: application.redirects ?? [] });
    }
    case "redirect-create": {
      const body = {
        applicationId: requireValue(applicationId, "application-id is required"),
        regex: requireValue(ctx.inputs.regex, "regex is required"),
        replacement: requireValue(ctx.inputs.replacement, "replacement is required"),
        permanent: ctx.inputs.permanent ?? false,
      };
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("redirects.create", body);
        return createdResult("redirect", asId(created.redirectId), created);
      });
    }
    case "redirect-update": {
      const body = pickDefined({
        redirectId: requireValue(ctx.inputs.redirectId, "redirect-id is required"),
        regex: ctx.inputs.regex,
        replacement: ctx.inputs.replacement,
        permanent: ctx.inputs.permanent,
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "redirect",
          resourceId: String(body.redirectId),
          result: await ctx.client.post("redirects.update", body),
        }),
      );
    }
    case "redirect-delete": {
      const redirectId = requireValue(ctx.inputs.redirectId, "redirect-id is required");
      return mutate(ctx, { redirectId }, async () => {
        await ctx.client.post("redirects.delete", { redirectId });
        return success({ resourceType: "redirect", resourceId: redirectId, result: { deleted: true } });
      });
    }
    default:
      throw new Error(`Unsupported redirect operation ${ctx.inputs.action}`);
  }
}

async function securityOps(ctx: OperationContext): Promise<OperationResult> {
  const applicationId = ctx.target.applicationId ?? ctx.inputs.applicationId;
  switch (ctx.inputs.action) {
    case "security-list":
    case "security-get": {
      if (ctx.inputs.securityId) {
        return success({
          resourceType: "security",
          resourceId: ctx.inputs.securityId,
          result: await ctx.client.get("security.one", { securityId: ctx.inputs.securityId }),
        });
      }
      const application = await ctx.client.getApplication(requireValue(applicationId, "application-id is required"));
      return success({ resourceType: "security", resourceId: application.applicationId, result: application.security ?? [] });
    }
    case "security-create": {
      const body = {
        applicationId: requireValue(applicationId, "application-id is required"),
        username: requireValue(ctx.inputs.username, "username is required"),
        password: requireValue(ctx.inputs.password, "password is required"),
      };
      return mutate(ctx, { ...body, password: "***" }, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("security.create", body);
        return createdResult("security", asId(created.securityId), created);
      });
    }
    case "security-update": {
      const body = pickDefined({
        securityId: requireValue(ctx.inputs.securityId, "security-id is required"),
        username: ctx.inputs.username,
        password: ctx.inputs.password,
      });
      return mutate(ctx, { ...body, password: body.password ? "***" : undefined }, async () =>
        success({
          resourceType: "security",
          resourceId: String(body.securityId),
          result: await ctx.client.post("security.update", body),
        }),
      );
    }
    case "security-delete": {
      const securityId = requireValue(ctx.inputs.securityId, "security-id is required");
      return mutate(ctx, { securityId }, async () => {
        await ctx.client.post("security.delete", { securityId });
        return success({ resourceType: "security", resourceId: securityId, result: { deleted: true } });
      });
    }
    default:
      throw new Error(`Unsupported security operation ${ctx.inputs.action}`);
  }
}

async function mountOps(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "mount-list": {
      const serviceId = requireValue(
        ctx.inputs.composeId ?? ctx.target.composeId ?? ctx.inputs.applicationId ?? ctx.target.applicationId,
        "compose-id or application-id is required",
      );
      return success({
        resourceType: "mount",
        result: await ctx.client.get("mounts.listByServiceId", { serviceId }),
      });
    }
    case "mount-get": {
      const mountId = requireValue(ctx.inputs.mountId, "mount-id is required");
      return success({ resourceType: "mount", resourceId: mountId, result: await ctx.client.get("mounts.one", { mountId }) });
    }
    case "mount-create": {
      const body = pickDefined({
        type: requireValue(ctx.inputs.mountType, "mount-type is required"),
        mountPath: requireValue(ctx.inputs.mountPath, "mount-path is required"),
        serviceId: requireValue(
          ctx.inputs.composeId ?? ctx.target.composeId ?? ctx.inputs.applicationId ?? ctx.target.applicationId,
          "compose-id or application-id is required",
        ),
        serviceType: ctx.inputs.composeId || ctx.target.composeId ? "compose" : "application",
        volumeName: ctx.inputs.volumeName,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("mounts.create", body);
        return createdResult("mount", asId(created.mountId), created);
      });
    }
    case "mount-update": {
      const body = pickDefined({
        mountId: requireValue(ctx.inputs.mountId, "mount-id is required"),
        mountPath: ctx.inputs.mountPath,
        type: ctx.inputs.mountType,
        volumeName: ctx.inputs.volumeName,
        ...payloadObject(ctx),
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "mount",
          resourceId: String(body.mountId),
          result: await ctx.client.post("mounts.update", body),
        }),
      );
    }
    case "mount-delete": {
      const mountId = requireValue(ctx.inputs.mountId, "mount-id is required");
      return mutate(ctx, { mountId }, async () => {
        await ctx.client.post("mounts.remove", { mountId });
        return success({ resourceType: "mount", resourceId: mountId, result: { deleted: true } });
      });
    }
    default:
      throw new Error(`Unsupported mount operation ${ctx.inputs.action}`);
  }
}

async function portOps(ctx: OperationContext): Promise<OperationResult> {
  const applicationId = requireValue(ctx.target.applicationId ?? ctx.inputs.applicationId, "application-id is required");
  switch (ctx.inputs.action) {
    case "port-get": {
      const portId = requireValue(ctx.inputs.portId, "port-id is required");
      return success({ resourceType: "port", resourceId: portId, result: await ctx.client.get("port.one", { portId }) });
    }
    case "port-create": {
      const body = {
        applicationId,
        publishedPort: requireValue(ctx.inputs.publishedPort, "published-port is required"),
        targetPort: requireValue(ctx.inputs.targetPort, "target-port is required"),
        protocol: ctx.inputs.protocol ?? "tcp",
        publishMode: ctx.inputs.publishMode ?? "ingress",
      };
      return mutate(ctx, body, async () => {
        const created = await ctx.client.post<Record<string, unknown>>("port.create", body);
        return createdResult("port", asId(created.portId), created);
      });
    }
    case "port-update": {
      const body = pickDefined({
        portId: requireValue(ctx.inputs.portId, "port-id is required"),
        publishedPort: ctx.inputs.publishedPort,
        targetPort: ctx.inputs.targetPort,
        protocol: ctx.inputs.protocol,
        publishMode: ctx.inputs.publishMode,
      });
      return mutate(ctx, body, async () =>
        success({
          resourceType: "port",
          resourceId: String(body.portId),
          result: await ctx.client.post("port.update", body),
        }),
      );
    }
    case "port-delete": {
      const portId = requireValue(ctx.inputs.portId, "port-id is required");
      return mutate(ctx, { portId }, async () => {
        await ctx.client.post("port.delete", { portId });
        return success({ resourceType: "port", resourceId: portId, result: { deleted: true } });
      });
    }
    default:
      throw new Error(`Unsupported port operation ${ctx.inputs.action}`);
  }
}

async function registryTest(ctx: OperationContext): Promise<OperationResult> {
  if (ctx.inputs.registryId) {
    return mutate(ctx, { registryId: ctx.inputs.registryId }, async () =>
      success({
        resourceType: "registry",
        resourceId: ctx.inputs.registryId,
        result: await ctx.client.post("registry.testRegistryById", { registryId: ctx.inputs.registryId }),
      }),
    );
  }
  return mutate(ctx, payloadObject(ctx), async () =>
    success({ resourceType: "registry", result: await ctx.client.post("registry.testRegistry", payloadObject(ctx)) }),
  );
}

async function apiCall(ctx: OperationContext): Promise<OperationResult> {
  const procedure = requireValue(ctx.inputs.procedure, "procedure is required");
  const method = ctx.inputs.httpMethod ?? (ctx.inputs.payload ? "POST" : "GET");
  const query = ctx.inputs.queryJson
    ? (parseJsonInput(ctx.inputs.queryJson, "query-json") as Record<string, string | number | boolean>)
    : undefined;
  const body = ctx.inputs.payload ? parseJsonInput(ctx.inputs.payload, "payload") : {};
  return mutate(ctx, { procedure, method, query, body }, async () => {
    const result =
      method === "GET" ? await ctx.client.get(procedure, query) : await ctx.client.post(procedure, body);
    return success({ resourceType: "api", result });
  });
}
