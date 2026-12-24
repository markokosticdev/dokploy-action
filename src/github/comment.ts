import * as github from "@actions/github";
import { stringifyRedacted } from "../client/redact.js";
import type { ActionInputs } from "../inputs.js";
import type { OperationResult } from "../types.js";

export async function upsertPullRequestComment(
  inputs: ActionInputs,
  result: OperationResult,
  secrets: string[],
): Promise<void> {
  if (!inputs.commentOnPr) {
    return;
  }
  const token = inputs.githubToken;
  if (!token) {
    throw new Error("comment-on-pr requires github-token");
  }
  const pullNumber = github.context.payload.pull_request?.number ?? github.context.issue.number;
  if (!pullNumber) {
    return;
  }

  const octokit = github.getOctokit(token);
  const marker = inputs.commentMarker;
  const body = [
    marker,
    `### Dokploy \`${inputs.action}\``,
    "",
    `- Status: **${result.status}**`,
    result.resourceId ? `- Resource: \`${result.resourceType ?? "resource"}:${result.resourceId}\`` : undefined,
    result.appName ? `- App name: \`${result.appName}\`` : undefined,
    result.deploymentId ? `- Deployment: \`${result.deploymentId}\`` : undefined,
    result.url ? `- URL: ${result.url}` : undefined,
    result.message ? `\n${result.message}` : undefined,
    "",
    "<details><summary>Result</summary>",
    "",
    "```json",
    stringifyRedacted(result.result ?? {}, secrets),
    "```",
    "",
    "</details>",
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    ...github.context.repo,
    issue_number: pullNumber,
    per_page: 100,
  });
  const existing = comments.find((comment) => comment.body?.includes(marker));
  if (existing) {
    await octokit.rest.issues.updateComment({
      ...github.context.repo,
      comment_id: existing.id,
      body,
    });
    return;
  }
  await octokit.rest.issues.createComment({
    ...github.context.repo,
    issue_number: pullNumber,
    body,
  });
}
