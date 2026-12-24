# Swarm verification

`compose-deploy` can verify a Docker Swarm rollout through the Dokploy API. No SSH access to worker nodes is required.

## Deploy wait sequence

1. Honour protected-target denylists and optional `expected-app-name`.
2. Snapshot existing `deployment.allByCompose` IDs. If Swarm verification is enabled, snapshot running task IDs.
3. Trigger `compose.deploy` or `compose.redeploy`. The trigger POST is not retried after it is sent.
4. Poll for a new deployment ID. If a new ID does not appear, fall back to `composeStatus`. On failure, deployment logs are written to the job log.
5. When `verify-swarm-rollout` is `true`, poll `docker.getStackContainersByAppName`, then `docker.getContainersByAppNameMatch`, until tasks stay stable for `rollout-stable-seconds` (default `30`).
6. When `expected-image` is set, inspect running containers with `docker.getConfig` and fail with `rolled-back` on mismatch.
7. When `health-url` is set, poll that URL until it returns a successful HTTP status.
8. Write outputs, a job summary, and an optional pull request comment.

## Rollback detection

The action reports `status=rolled-back` when:

- Swarm tasks fail and the previously running task IDs are restored
- Every current task has failed
- Running containers do not match `expected-image` after the deploy reports success

## Useful inputs

```yaml
verify-swarm-rollout: true
rollout-stable-seconds: 30
expected-image: ghcr.io/example/web:${{ github.sha }}
health-url: https://web.example.com/healthz
wait-timeout: 1200
poll-interval: 10
```

Use `rollout-verify` to check an already deployed stack without triggering a new deploy. Use `container-list` to inspect current tasks.
