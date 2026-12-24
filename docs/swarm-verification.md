# Swarm verification

`compose-deploy` can verify a Docker Swarm rollout through the Dokploy API. No SSH access to worker nodes is required.

## Deploy wait sequence

1. Honour protected-target denylists and optional `expected-app-name`.
2. Snapshot existing `deployment.allByCompose` IDs. If Swarm verification is enabled, snapshot running task IDs.
3. Trigger `compose.deploy` or `compose.redeploy`. The trigger POST is not retried after it is sent.
4. Poll for a new deployment ID. A pre-trigger deployment is never treated as the new one. If a new ID does not appear, fall back to `composeStatus`: `done` or `idle` is success after progress is observed, and `error` is failure. On failure, deployment logs are written to the job log.
5. When `verify-swarm-rollout` is `true`, poll `docker.getStackContainersByAppName`, then `docker.getContainersByAppNameMatch`, until the selected services stay stable for `rollout-stable-seconds` (default `30`).
6. Desired running tasks must have `currentState` starting with `Running`, and the running count must match the desired replica count. Task names such as `<stack>_<service>.<slot>.<taskid>` are parsed to the service name, so `swarm-services: web:2,worker:1` matches those tasks exactly.
7. When `expected-image` is set, resolve running Docker containers with `docker.getContainersByAppNameMatch`, inspect them with `docker.getConfig`, and compare the image exactly or by digest. Stack task IDs are not used as container IDs. If inspect cannot run or returns no image, verification fails with `rolled-back`.
8. When `health-url` is set, poll that URL until it returns `health-expected-status` (default `200`) or `health-timeout` elapses.
9. Write outputs, a job summary, and an optional pull request comment.

## Service selection

`swarm-services` is a comma-separated list of service names. Append `:replicas` to require an exact running count, for example `web:2,worker:1`. When omitted, every discovered service is checked.

## Rollback detection

The action reports `status=rolled-back` when:

- A new task is `Failed` or `Rejected`
- A new task is `Shutdown` and has an error
- A task error mentions `rollback`
- Previously running task IDs are restored after a failed rollout
- Running containers do not match `expected-image` after the deploy reports success

## Useful inputs

```yaml
verify-swarm-rollout: true
swarm-services: web:2
rollout-stable-seconds: 30
expected-image: ghcr.io/example/web:${{ github.sha }}
health-url: https://web.example.com/healthz
health-expected-status: 200
wait-timeout: 1200
poll-interval: 10
```

Use `rollout-verify` to check an already deployed stack without triggering a new deploy. Use `container-list` to inspect current tasks.
