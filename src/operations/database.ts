import { databaseId, databaseIdField } from "../client/dokploy.js";
import { asId } from "../util/id.js";
import { mergeEnv } from "../env/merge.js";
import { ActionError } from "../errors.js";
import { assertNotProtected } from "../guards/index.js";
import { resolveDatabase, requireValue } from "../resolve/index.js";
import type { DatabaseRecord, DatabaseType, OperationResult } from "../types.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { createdResult, mutate, payloadObject, pickDefined, requireEnvironmentId } from "./helpers.js";

export async function runDatabaseOperation(ctx: OperationContext): Promise<OperationResult> {
  const type = requireValue(ctx.inputs.databaseType, "database-type is required");
  switch (ctx.inputs.action) {
    case "database-list":
      return success({
        resourceType: "database",
        result: await ctx.client.searchDatabase(type, {
          name: ctx.inputs.databaseName,
          environmentId: ctx.target.environmentId,
          projectId: ctx.target.projectId,
        }),
      });
    case "database-get": {
      const database = await loadDatabase(ctx, type);
      return success({
        resourceType: "database",
        resourceId: databaseId(database, type),
        appName: database.appName,
        result: database,
      });
    }
    case "database-create":
      return createDatabase(ctx, type);
    case "database-ensure":
      return ensureDatabase(ctx, type);
    case "database-deploy":
      return simpleDatabaseMutation(ctx, type, `${type}.deploy`);
    case "database-start":
      return simpleDatabaseMutation(ctx, type, `${type}.start`);
    case "database-stop":
      return simpleDatabaseMutation(ctx, type, `${type}.stop`);
    case "database-reload":
      return simpleDatabaseMutation(ctx, type, `${type}.reload`);
    case "database-rebuild":
      return simpleDatabaseMutation(ctx, type, `${type}.rebuild`);
    case "database-set-env":
      return setDatabaseEnv(ctx, type);
    case "database-set-external-port":
      return setExternalPort(ctx, type);
    case "database-logs":
      return databaseLogs(ctx, type);
    case "database-delete":
      return deleteDatabase(ctx, type);
    default:
      throw new Error(`Unsupported database operation ${ctx.inputs.action}`);
  }
}

async function createDatabase(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const environmentId = requireEnvironmentId(ctx);
  const name = requireValue(ctx.inputs.databaseName ?? ctx.inputs.name, "database-name is required");
  const body = pickDefined({
    name,
    environmentId,
    appName: ctx.inputs.appName,
    description: ctx.inputs.description,
    dockerImage: ctx.inputs.dockerImage,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
    databaseName: ctx.inputs.databaseNameValue,
    databaseUser: ctx.inputs.databaseUser,
    databasePassword: ctx.inputs.databasePassword,
    databaseRootPassword: ctx.inputs.databaseRootPassword,
    ...payloadObject(ctx),
  });
  return mutate(ctx, body, async () => {
    const created = await ctx.client.post<Record<string, unknown>>(`${type}.create`, body);
    const id = asId(created[databaseIdField(type)]);
    return createdResult("database", id, created, typeof created.appName === "string" ? created.appName : undefined);
  });
}

async function ensureDatabase(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const existing = await resolveDatabase(ctx.client, ctx.inputs, type);
  if (existing) {
    guardDatabase(ctx, existing);
    return success({
      resourceType: "database",
      resourceId: databaseId(existing, type),
      appName: existing.appName,
      result: existing,
      message: "Database already exists",
    });
  }
  return createDatabase(ctx, type);
}

async function simpleDatabaseMutation(
  ctx: OperationContext,
  type: DatabaseType,
  procedure: string,
): Promise<OperationResult> {
  const database = await loadDatabase(ctx, type);
  guardDatabase(ctx, database);
  const id = databaseId(database, type);
  const body = { [databaseIdField(type)]: id };
  return mutate(ctx, { procedure, ...body }, async () => {
    const result = await ctx.client.post(procedure, body);
    return success({ resourceType: "database", resourceId: id, appName: database.appName, result });
  });
}

async function setDatabaseEnv(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const database = await loadDatabase(ctx, type);
  guardDatabase(ctx, database);
  const id = databaseId(database, type);
  const env = mergeEnv({
    current: database.env,
    incoming: ctx.inputs.env,
    incomingJson: ctx.inputs.envJson,
    deleteKeys: ctx.inputs.envDeleteKeys,
    mode: ctx.inputs.envMergeMode,
  });
  const body = { [databaseIdField(type)]: id, env };
  return mutate(ctx, body, async () => {
    await ctx.client.post(`${type}.saveEnvironment`, body);
    return success({ resourceType: "database", resourceId: id, result: { envUpdated: true } });
  });
}

async function setExternalPort(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const database = await loadDatabase(ctx, type);
  guardDatabase(ctx, database);
  const id = databaseId(database, type);
  const externalPort = ctx.inputs.externalPort ?? null;
  const procedure = type === "libsql" ? "libsql.saveExternalPorts" : `${type}.saveExternalPort`;
  const body =
    type === "libsql"
      ? { libsqlId: id, externalPort }
      : { [databaseIdField(type)]: id, externalPort };
  return mutate(ctx, body, async () => {
    await ctx.client.post(procedure, body);
    return success({ resourceType: "database", resourceId: id, result: { externalPort } });
  });
}

async function databaseLogs(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const database = await loadDatabase(ctx, type);
  const id = databaseId(database, type);
  const logs = await ctx.client.get(`${type}.readLogs`, {
    [`${type}Id`]: id,
    tail: ctx.inputs.tail,
    search: ctx.inputs.search,
    appName: database.appName,
  });
  return success({ resourceType: "database", resourceId: id, appName: database.appName, result: { logs } });
}

async function deleteDatabase(ctx: OperationContext, type: DatabaseType): Promise<OperationResult> {
  const database = await loadDatabase(ctx, type);
  guardDatabase(ctx, database);
  const id = databaseId(database, type);
  const body = { [databaseIdField(type)]: id };
  return mutate(ctx, body, async () => {
    await ctx.client.post(`${type}.remove`, body);
    return success({ resourceType: "database", resourceId: id, result: { deleted: true } });
  });
}

async function loadDatabase(ctx: OperationContext, type: DatabaseType): Promise<DatabaseRecord> {
  const resolved = await resolveDatabase(ctx.client, ctx.inputs, type);
  if (resolved) {
    return resolved;
  }
  const id = ctx.target.databaseId ?? ctx.inputs.databaseId;
  if (!id) {
    throw new ActionError("database-id or database-name is required");
  }
  return ctx.client.getDatabase(type, id);
}

function guardDatabase(ctx: OperationContext, database: DatabaseRecord): void {
  assertNotProtected(ctx.inputs, { appName: database.appName, name: database.name });
}
