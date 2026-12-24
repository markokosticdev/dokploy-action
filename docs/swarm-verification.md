# Swarm verification

`compose-deploy` can verify a Docker Swarm rollout through the Dokploy API. No SSH access to worker nodes is required.

## Deploy wait sequence

1. Honour protected-target denylists and optional `expected-app-name`.
2. Snapshot existing `deployment.allByCompose` IDs. If Swarm verification is enabled, snapshot the current Swarm services or tasks. A snapshot failure is logged as a warning and verification continues.
3. Trigger `compose.deploy` or `compose.redeploy`. The trigger POST is not retried after it is sent.
4. Poll for a new deployment ID. A pre-trigger deployment is never treated as the new one. If a new ID does not appear, fall back to `composeStatus`: `done` or `idle` is success after progress is observed, and `error` is failure. On failure, deployment logs are written to the job log.
5. When `verify-swarm-rollout` is `true`, wait until the selected services stay stable for `rollout-stable-seconds` (default `30`). The default mode is `rollout-verification: service`.
6. Compose deploy wait and Swarm wait share one `wait-timeout` deadline.
7. When `health-url` is set, poll that URL until it returns `health-expected-status` (default `200`) or `health-timeout` elapses.
8. Write outputs, a job summary, and an optional pull request comment.

## Service verification

Each service is inspected as `<appName>_<service>` through `docker.getConfig`. The action reads:

- `UpdateStatus.State`
- `Version.Index`
- `Spec.Mode.Replicated.Replicas`
- `Spec.TaskTemplate.ContainerSpec.Image`

Missing services are polled until the shared deadline.

### Update state machine

- `updating` and `rollback_started` keep polling.
- `paused`, `rollback_completed`, and `rollback_paused` fail with `rolled-back` only after a new update has started (version or state changed from the pre-deploy snapshot).
- If `Version.Index` and `UpdateStatus.State` are unchanged from a stale pre-deploy failure, the action keeps polling.
- Stability requires observed progress: a version bump, an `updating` state, or an image change. The exception is a same-digest redeploy that already matches `expected-image` and is healthy.
- A successful pre-deploy snapshot with no record for a service treats that service later appearing healthy as observed progress only when the snapshot also saw no running tasks for that service.
- If pre-deploy tasks already existed, a missing service inspect is not a first deploy and cannot pass an unchanged completed service.
- The pre-deploy snapshot is retried on transient errors. If it still fails, a completed service passes only after observed progress (`updating`, version, image, or state change) or the same-digest healthy exception. An unchanged completed service times out.
- Service verification accepts a `docker.getConfig` payload only when it has Swarm service fields (`Spec`, `UpdateStatus`, or `Version`). Container inspect `Config.Image` and image IDs are not used.

## Task verification

Set `rollout-verification: tasks` to poll `docker.getStackContainersByAppName`, then `docker.getContainersByAppNameMatch`. Desired running tasks must have `currentState` starting with `Running`. Task names such as `<stack>_<service>.<slot>.<taskid>` are parsed to the service name, so `swarm-services: web:2,worker:1` matches those tasks exactly.

## Images and replicas

- `expected-image` is compared to `Spec.TaskTemplate.ContainerSpec.Image` in service mode, or container `Config.Image` in task mode. Image IDs are never used as a fallback.
- If `expected-image` contains `@sha256:...`, the running image must include that digest. A tag-only value is not accepted.
- `expected-image-services` limits the image check to a comma-separated subset of `swarm-services`. The default is every verified service.
- During a start-first update, an image mismatch is treated as not stable yet. The action fails only at timeout if the mismatch is still present.
- Replica counts come from `name:N` in `swarm-services`. When `:N` is omitted, service mode uses `Spec.Mode.Replicated.Replicas`.

## Transient polling

`compose-deploy` wait and Swarm wait retry network errors, HTTP 5xx, HTTP 404, and HTTP 400 responses whose message mentions `SSH connection`, `Services not found`, `Remote command failed`, or `exit code 128`. `401` and `403` fail immediately.

## Service selection

`swarm-services` is a comma-separated list of service names. Append `:replicas` to require an exact running count, for example `web:2,worker:1`. When omitted, every discovered service is checked.

## Useful inputs

```yaml
verify-swarm-rollout: true
rollout-verification: service
swarm-services: web:2
expected-image: ghcr.io/example/web:${{ github.sha }}
expected-image-services: web
rollout-stable-seconds: 30
health-url: https://web.example.com/healthz
health-expected-status: 200
wait-timeout: 1200
poll-interval: 10
```

Use `rollout-verify` to check an already deployed stack without triggering a new deploy. Use `container-list` to inspect current tasks.
