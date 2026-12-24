import { ActionError } from "../errors.js";
import { asId } from "../util/id.js";
import { requireValue } from "../resolve/index.js";
import type { DomainRecord, OperationResult } from "../types.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { createdResult, mutate, pickDefined } from "./helpers.js";

export async function runDomainOperation(ctx: OperationContext): Promise<OperationResult> {
  switch (ctx.inputs.action) {
    case "domain-list":
      return listDomains(ctx);
    case "domain-generate":
      return generateDomain(ctx);
    case "domain-create":
      return createDomain(ctx);
    case "domain-ensure":
      return ensureDomain(ctx);
    case "domain-update":
      return updateDomain(ctx);
    case "domain-delete":
      return deleteDomain(ctx);
    case "domain-validate":
      return validateDomain(ctx);
    default:
      throw new Error(`Unsupported domain operation ${ctx.inputs.action}`);
  }
}

async function listDomains(ctx: OperationContext): Promise<OperationResult> {
  if (ctx.target.composeId ?? ctx.inputs.composeId) {
    const composeId = ctx.target.composeId ?? ctx.inputs.composeId ?? "";
    return success({ resourceType: "domain", resourceId: composeId, result: await ctx.client.listDomainsForCompose(composeId) });
  }
  if (ctx.target.applicationId ?? ctx.inputs.applicationId) {
    const applicationId = ctx.target.applicationId ?? ctx.inputs.applicationId ?? "";
    return success({
      resourceType: "domain",
      resourceId: applicationId,
      result: await ctx.client.listDomainsForApplication(applicationId),
    });
  }
  throw new ActionError("domain-list requires a compose or application target");
}

async function generateDomain(ctx: OperationContext): Promise<OperationResult> {
  const appName = requireValue(ctx.inputs.appName ?? ctx.target.appName, "app-name is required");
  const result = await ctx.client.post("domain.generateDomain", {
    appName,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
  });
  const host = generatedHost(result);
  return success({
    resourceType: "domain",
    appName,
    host,
    url: host ? `https://${host}` : undefined,
    result,
  });
}

function generatedHost(result: unknown): string | undefined {
  if (typeof result === "string" && result.trim() !== "") {
    return result.replace(/^https?:\/\//, "");
  }
  if (typeof result === "object" && result !== null) {
    const record = result as Record<string, unknown>;
    for (const key of ["host", "domain", "url"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") {
        return value.replace(/^https?:\/\//, "");
      }
    }
  }
  return undefined;
}

async function createDomain(ctx: OperationContext): Promise<OperationResult> {
  const host = requireValue(ctx.inputs.host, "host is required");
  const body = pickDefined({
    host,
    path: ctx.inputs.path,
    port: ctx.inputs.port,
    https: ctx.inputs.https,
    certificateType: ctx.inputs.certificateType,
    composeId: ctx.target.composeId ?? ctx.inputs.composeId,
    applicationId: ctx.target.applicationId ?? ctx.inputs.applicationId,
    serviceName: ctx.inputs.serviceName,
  });
  return mutate(ctx, body, async () => {
    const created = await ctx.client.post<Record<string, unknown>>("domain.create", body);
    const domainId = asId(created.domainId);
    return createdResult("domain", domainId, created);
  });
}

async function ensureDomain(ctx: OperationContext): Promise<OperationResult> {
  const host = requireValue(ctx.inputs.host, "host is required");
  const existing = (await listCurrentDomains(ctx)).find((domain) => domain.host === host);
  if (existing) {
    return success({
      resourceType: "domain",
      resourceId: existing.domainId,
      url: `https://${existing.host}`,
      result: existing,
      message: "Domain already exists",
    });
  }
  return createDomain(ctx);
}

async function updateDomain(ctx: OperationContext): Promise<OperationResult> {
  const domainId = requireValue(ctx.inputs.domainId, "domain-id is required");
  const current = await ctx.client.get<DomainRecord>("domain.one", { domainId });
  const body = pickDefined({
    domainId,
    host: ctx.inputs.host ?? current.host,
    path: ctx.inputs.path,
    port: ctx.inputs.port,
    https: ctx.inputs.https,
    certificateType: ctx.inputs.certificateType,
    serviceName: ctx.inputs.serviceName,
  });
  return mutate(ctx, body, async () => {
    const result = await ctx.client.post("domain.update", body);
    return success({ resourceType: "domain", resourceId: domainId, result });
  });
}

async function deleteDomain(ctx: OperationContext): Promise<OperationResult> {
  const domainId = requireValue(ctx.inputs.domainId, "domain-id is required");
  return mutate(ctx, { domainId }, async () => {
    await ctx.client.post("domain.delete", { domainId });
    return success({ resourceType: "domain", resourceId: domainId, result: { deleted: true } });
  });
}

async function validateDomain(ctx: OperationContext): Promise<OperationResult> {
  const domain = requireValue(ctx.inputs.host, "host is required");
  const result = await ctx.client.post("domain.validateDomain", {
    domain,
    serverId: ctx.inputs.serverId ?? ctx.target.serverId,
  });
  return success({ resourceType: "domain", result });
}

async function listCurrentDomains(ctx: OperationContext): Promise<DomainRecord[]> {
  if (ctx.target.composeId ?? ctx.inputs.composeId) {
    return ctx.client.listDomainsForCompose(ctx.target.composeId ?? ctx.inputs.composeId ?? "");
  }
  if (ctx.target.applicationId ?? ctx.inputs.applicationId) {
    return ctx.client.listDomainsForApplication(ctx.target.applicationId ?? ctx.inputs.applicationId ?? "");
  }
  return [];
}
