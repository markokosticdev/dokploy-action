import { envToMap } from "../env/parse.js";
import { assertNotProtected } from "../guards/index.js";
import type { ComposeRecord, OperationResult, ProjectRecord } from "../types.js";
import { hoursToMs, parseTimestamp } from "../util/time.js";
import type { OperationContext } from "./context.js";
import { success } from "./context.js";
import { mutate } from "./helpers.js";

export async function runEphemeralCleanup(ctx: OperationContext): Promise<OperationResult> {
  const prefix = ctx.inputs.ephemeralPrefix;
  const ttlMs = hoursToMs(ctx.inputs.ttlHours);
  const now = ctx.clock.now();
  const candidates = await findEphemeralCompose(ctx, prefix);
  const expired: ComposeRecord[] = [];

  for (const compose of candidates) {
    assertNotProtected(ctx.inputs, {
      composeId: compose.composeId,
      appName: compose.appName,
      name: compose.name,
    });
    if (isExpired(compose, ctx.inputs.expiresAtKey, ttlMs, now)) {
      expired.push(compose);
    }
  }

  return mutate(
    ctx,
    {
      prefix,
      ttlHours: ctx.inputs.ttlHours,
      expired: expired.map((item) => ({ composeId: item.composeId, name: item.name, appName: item.appName })),
    },
    async () => {
      const deleted: string[] = [];
      for (const compose of expired) {
        await ctx.client.post("compose.delete", {
          composeId: compose.composeId,
          deleteVolumes: ctx.inputs.deleteVolumes,
        });
        deleted.push(compose.composeId);
      }
      return success({
        resourceType: "compose",
        result: { deleted, skipped: candidates.length - deleted.length },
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

  return [...found.values()];
}

function matchesPrefix(compose: ComposeRecord, prefix: string): boolean {
  return compose.name.startsWith(prefix) || compose.appName.startsWith(prefix);
}

export function isExpired(
  compose: ComposeRecord,
  expiresAtKey: string,
  ttlMs: number,
  now: number,
): boolean {
  const env = envToMap(compose.env);
  const expiresAt = parseTimestamp(env.get(expiresAtKey));
  if (expiresAt !== undefined) {
    return expiresAt <= now;
  }
  const createdAt = parseTimestamp(compose.createdAt);
  if (createdAt === undefined) {
    return false;
  }
  return createdAt + ttlMs <= now;
}
