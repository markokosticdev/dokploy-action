import type { ComposeRecord } from "../types.js";
import { waitForNewDeployment, deploymentIds } from "../wait/deployment.js";
import type { OperationContext } from "./context.js";
import { pollMs, timeoutMs } from "./context.js";

export function defaultDownCommand(compose: ComposeRecord): string {
  if (compose.composeType === "docker-compose") {
    return `compose -p ${compose.appName} down`;
  }
  return `stack rm ${compose.appName}`;
}

export async function runDownBeforeDelete(ctx: OperationContext, compose: ComposeRecord): Promise<void> {
  if (!ctx.inputs.downBeforeDelete) {
    return;
  }
  const previousCommand = ctx.inputs.restoreCommand ?? compose.command ?? "";
  const downCommand = ctx.inputs.downCommand ?? defaultDownCommand(compose);
  await ctx.client.post("compose.update", { composeId: compose.composeId, command: downCommand });
  try {
    const previous = deploymentIds(await ctx.client.listComposeDeployments(compose.composeId));
    await ctx.client.trigger("compose.deploy", { composeId: compose.composeId });
    if (ctx.inputs.wait) {
      await waitForNewDeployment({
        client: ctx.client,
        previousIds: previous,
        list: () => ctx.client.listComposeDeployments(compose.composeId),
        timeoutMs: timeoutMs(ctx.inputs),
        pollIntervalMs: pollMs(ctx.inputs),
        clock: ctx.clock,
        fallbackStatus: async () => (await ctx.client.getCompose(compose.composeId)).composeStatus,
        fallbackSuccess: ["done", "idle"],
        fallbackFailure: ["error"],
      });
    }
  } finally {
    await ctx.client.post("compose.update", { composeId: compose.composeId, command: previousCommand });
  }
}
