import { envToMap } from "../env/parse.js";
import { assertNotProtected } from "../guards/index.js";
import type { ComposeRecord, OperationResult, ProjectRecord } from "../types.js";
import { matchesDescriptionFilter, parseDescriptionMetadata } from "../util/description.js";
import { parseTimestamp } from "../util/time.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { runDownBeforeDelete } from "./down.js";
import { mutate } from "./helpers.js";

export async function runEphemeralCleanup(ctx: OperationContext): Promise<OperationResult> {
  const prefix = ctx.inputs.ephemeralPrefix;
  const now = ctx.clock.now();
  const candidates = await findEphemeralCompose(ctx, prefix);
  const expired: ComposeRecord[] = [];
  let skippedWithoutExpiry = 0;

  for (const compose of candidates) {
    assertNotProtected(ctx.inputs, {
      composeId: compose.composeId,
      appName: compose.appName,
      name: compose.name,
    });
    if (!matchesDescriptionFilter(compose.description, ctx.inputs.descriptionMatch)) {
      continue;
    }
    const expiry = resolveExpiry(compose, ctx.inputs.expiresAtKey);
    if (expiry === undefined) {
      skippedWithoutExpiry += 1;
      ctx.log.debug(
        ctx.inputs.skipWithoutExpiry
          ? `Skipping ${compose.composeId}: missing expiresAt metadata`
          : `Skipping ${compose.composeId}: missing expiresAt metadata; createdAt TTL is not used`,
      );
      continue;
    }
    if (expiry <= now) {
      expired.push(compose);
    }
  }

  return mutate(
    ctx,
    {
      prefix,
      descriptionMatch: ctx.inputs.descriptionMatch,
      skipWithoutExpiry: ctx.inputs.skipWithoutExpiry,
      expired: expired.map((item) => ({ composeId: item.composeId, name: item.name, appName: item.appName })),
    },
    async () => {
      const deleted: string[] = [];
      for (const compose of expired) {
        await runDownBeforeDelete(ctx, compose);
        await ctx.client.post("compose.delete", {
          composeId: compose.composeId,
          deleteVolumes: ctx.inputs.deleteVolumes,
        });
        deleted.push(compose.composeId);
      }
      return success({
        resourceType: "compose",
        result: {
          deleted,
          skipped: candidates.length - deleted.length,
          skippedWithoutExpiry,
        },
        message: `Deleted ${deleted.length} expired ephemeral compose stack(s).`,
      });
    },
  );
}

async function findEphemeralCompose(ctx: OperationContext, prefix: string): Promise<ComposeRecord[]> {
  const found = new Map<string, ComposeRecord>();
  const searched = await ctx.client.searchCompose({
    q: prefix,
    environmentId: ctx.target.environmentId,
    projectId: ctx.target.projectId,
    limit: 100,
  });
  for (const compose of searched) {
    if (matchesPrefix(compose, prefix)) {
      found.set(compose.composeId, compose);
    }
  }

  const projects: ProjectRecord[] = ctx.target.projectId
    ? [await ctx.client.getProject(ctx.target.projectId)]
    : await ctx.client.listProjects();

  for (const project of projects) {
    const environments = project.environments ?? (await ctx.client.listEnvironments(project.projectId));
    for (const environment of environments) {
      if (ctx.target.environmentId && environment.environmentId !== ctx.target.environmentId) {
        continue;
      }
      const detailed =
        environment.compose && environment.compose.length > 0
          ? environment
          : await ctx.client.getEnvironment(environment.environmentId);
      for (const compose of detailed.compose ?? []) {
        if (matchesPrefix(compose, prefix)) {
          found.set(compose.composeId, compose);
        }
      }
    }
  }

  const hydrated: ComposeRecord[] = [];
  for (const compose of found.values()) {
    if (compose.description !== undefined && compose.env !== undefined) {
      hydrated.push(compose);
    } else {
      hydrated.push(await ctx.client.getCompose(compose.composeId));
    }
  }
  return hydrated;
}

function matchesPrefix(compose: ComposeRecord, prefix: string): boolean {
  return compose.name.startsWith(prefix) || compose.appName.startsWith(prefix);
}

export function resolveExpiry(compose: ComposeRecord, expiresAtKey: string): number | undefined {
  const metadata = parseDescriptionMetadata(compose.description);
  if (metadata.expiresAt !== undefined) {
    return metadata.expiresAt;
  }
  return parseTimestamp(envToMap(compose.env).get(expiresAtKey));
}

export function isExpired(
  compose: ComposeRecord,
  expiresAtKey: string,
  _ttlMs: number,
  now: number,
): boolean {
  const expiry = resolveExpiry(compose, expiresAtKey);
  if (expiry === undefined) {
    return false;
  }
  return expiry <= now;
}
