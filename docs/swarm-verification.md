# Swarm verification

`compose-deploy` can verify a Docker Swarm or Compose rollout through the Dokploy API. No SSH access to worker nodes is required.

## Deploy wait sequence

1. Honour protected-target denylists and optional `expected-app-name`.
2. Snapshot existing `deployment.allByCompose` IDs. If Swarm verification is enabled, snapshot the current Swarm services or tasks. A snapshot failure is logged as a warning and verification continues.
3. Trigger `compose.deploy` or `compose.redeploy`. The trigger POST is not retried after it is sent.
4. Poll for a new deployment ID. A pre-trigger deployment is never treated as the new one. If a new ID does not appear, fall back to `composeStatus`: `done` or `idle` is success after progress is observed, and `error` is failure. On failure, deployment logs are written to the job log.
5. When `verify-swarm-rollout` is `true`, wait until the selected services stay stable for `rollout-stable-seconds` (default `30`). The default mode is `rollout-verification: service`.
6. Compose deploy wait and Swarm wait share one `wait-timeout` deadline.
7. When `health-url` is set, poll that URL until it returns `health-expected-status` (default `200`) or `health-timeout` elapses.
8. Write outputs, a job summary, and an optional pull request comment.

## Discovery

The action reads live Dokploy container lists rather than assuming a single name or payload shape:

- `docker.getStackContainersByAppName` returns Swarm task rows. Task `containerId` values are task IDs. Names are usually `<appName>_<service>.<slot>`, and the list can include historical shutdown or failed tasks. Rows have no image field.
- `docker.getContainersByAppNameMatch` with `appType=stack` returns live running containers. Those rows have Docker container IDs and no image field.
- `docker.getContainersByAppNameMatch` with `appType=docker-compose` is used when the stack lists are empty, so a Compose project can still be verified.
- `docker.getServiceContainersByAppName` is queried as `<appName>_<service>` when the stack lists are empty. A bare `appName` query does not match Swarm stack services.
- `docker.getConfig` inspects a Swarm service as `<appName>_<service>` and inspects a running container by Docker container ID.

Historical shutdown tasks are ignored for replica counts. Live running containers are preferred when they are present. Service matching accepts `<appName>_<service>`, `<appName>_<service>.<slot>`, and `<appName>_<service>.<slot>.<taskid>`.

## Service verification

Each service is inspected as `<appName>_<service>` through `docker.getConfig`. When the payload includes Swarm service fields, the action reads:

- `UpdateStatus.State`
- `Version.Index`
- `Spec.Mode.Replicated.Replicas`
- `Spec.TaskTemplate.ContainerSpec.Image`

If Dokploy returns a container inspect payload, or omits `Version.Index` and `UpdateStatus.State`, verification continues from live task IDs, container IDs, and images.

Missing services are polled until the shared deadline.

### Update state machine

- `updating` and `rollback_started` keep polling.
- `paused`, `rollback_completed`, and `rollback_paused` fail with `rolled-back` only after a new update has started (version, state, identity, or image changed from the pre-deploy snapshot).
- If `Version.Index` and `UpdateStatus.State` are unchanged from a stale pre-deploy failure, the action keeps polling.
- Stability requires observed progress: a version bump, an `updating` state, an image change, or a running task/container ID change. The exception is a same-digest redeploy that already matches `expected-image` and is healthy.
- A successful pre-deploy snapshot with no record for a service treats that service later appearing healthy as observed progress only when the snapshot also saw no running tasks for that service.
- If pre-deploy tasks already existed, a missing service inspect is not a first deploy and cannot pass an unchanged completed service.
- The pre-deploy snapshot is retried on transient errors. If it still fails, a completed service passes only after observed progress (`updating`, version, image, identity, or state change) or the same-digest healthy exception. An unchanged completed service times out.
- Service verification accepts a `docker.getConfig` payload as a service inspect only when it has Swarm service fields (`Spec`, `UpdateStatus`, or `Version`). Container inspect `Config.Image` is used later for image checks, not as a service inspect.

## Task verification

Set `rollout-verification: tasks` to poll stack tasks, live matching containers, and prefixed Swarm service tasks. Desired running tasks must be in a running state. Task names such as `<stack>_<service>.<slot>` and `<stack>_<service>.<slot>.<taskid>` are parsed to the service name, so `swarm-services: web:2,worker:1` matches those tasks exactly.

## Images and replicas

- `expected-image` is compared to `Spec.TaskTemplate.ContainerSpec.Image` when service inspect provides it, otherwise to container `Config.Image`, `Image`, or `RepoDigests` from `docker.getConfig`. Image IDs are never used as a fallback.
- List rows that omit `image` always trigger `docker.getConfig` for the relevant running containers. Inspect results are cached by container ID across polls.
- If `expected-image` contains `@sha256:...`, the running image must include that digest. A tag-only value is not accepted.
- `expected-image-services` limits the image check to a comma-separated subset of `swarm-services`. The default is every verified service.
- During a start-first update, an image mismatch is treated as not stable yet. The action fails only at timeout if the mismatch is still present.
- Replica counts come from `name:N` in `swarm-services`. When `:N` is omitted, service mode uses `Spec.Mode.Replicated.Replicas`.

A Swarm wait timeout includes a concise diagnostic of seen versus expected services, replica counts, and the expected image. The diagnostic does not include environment values or inspect payloads.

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
