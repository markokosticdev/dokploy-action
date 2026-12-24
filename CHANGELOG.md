# Changelog

## 1.0.10

- Discover Swarm services as `<appName>_<service>` and match two-part task names such as `<appName>_<service>.<slot>`.
- Prefer live running containers, ignore historical shutdown tasks, and inspect `docker.getConfig` when list rows omit image fields.
- Treat task or container ID changes as rollout progress when Dokploy omits `Version.Index` or `UpdateStatus.State`.
- Include a secret-safe seen-versus-expected diagnostic when Swarm verification times out.

## 1.0.9

- Ignore a stale pre-deploy `error` status until the new deployment has been observed as `running`.
- Load the root action and all seven sub-actions in CI and release through `uses:` so GitHub Actions validates every `action.yml` and entrypoint.
- Redact secret-like deployment log values on failure and keep a trailing line window.
- Document pinning `uses:` to a full 40-character commit SHA with a `# v1.0.x` comment.

## 1.0.8

- Remove `runs.env` from every Node sub-action manifest. `runs.env` is valid only for `using: docker`.
- Add a committed `index.js` entrypoint for each sub-action that sets `DOKPLOY_ACTION` and loads `dist/index.js`.
- Default each sub-action `action` input to the operation that alias runs.
- Mark the CommonJS bundle with `dist/package.json` so Node can load `dist/index.js` while the repository uses `"type": "module"`.
- Validate all eight `action.yml` files against the GitHub Actions `node24` metadata schema.

## 1.0.7

- Quote action manifest descriptions that contain colons so GitHub Actions can parse every `action.yml`.
- Add a Vitest check that parses every repository YAML file with a strict YAML parser.

## 1.0.6

- Keep the Swarm progress requirement after a failed snapshot. An unchanged completed service times out unless the same-digest healthy exception applies.

## 1.0.5

- Count a first deploy only when the successful snapshot saw no running tasks for that service.
- Retry transient pre-deploy snapshot failures before giving up.

## 1.0.4

- Keep the Swarm progress requirement after a failed pre-deploy snapshot.
- Treat a first deploy as progress when a successful snapshot had no record for the service.
- Accept service inspect payloads only when they include Swarm service fields.

## 1.0.3

- Default Swarm verification to service inspect (`UpdateStatus`, `Version.Index`, replicas, and spec image).
- Keep polling stale pre-deploy failure states, missing services, start-first image mismatches, and transient Dokploy/SSH errors.
- Scope `expected-image` with `expected-image-services` and require digest matches when a digest is supplied.
- Share one `wait-timeout` deadline across compose deploy wait and Swarm wait.
- Emit `created` from `compose-ensure` and `host`/`url` from `domain-generate`.

## 1.0.2

- Parse ephemeral description metadata from both newline and semicolon `key=value` forms.
- Match Swarm services from `<stack>_<service>.<slot>.<taskid>` task names without substring matching.
- Inspect `expected-image` with real Docker container IDs from `docker.getContainersByAppNameMatch`.

## 1.0.1

- Move floating `vX` and `vX.Y` tags after a GitHub Release.
- Expire ephemeral stacks from description `expiresAt` metadata instead of `createdAt` plus TTL.
- Persist Compose GitHub source fields and match Dokploy appName suffixes.
- Resolve compose logs without requiring `container-id`.
- Tighten Swarm verification, deployment fallback, HTTP backoff, and libsql name lookup.

## 1.0.0

- Initial public release of the Dokploy GitHub Action.
- Root `action` selector plus Compose, application, domain, and preview aliases.
- Swarm rollout verification, env quoting, protected targets, dry-run, PR comments, and job summaries.
- Operations covering projects, environments, Compose, applications, databases, domains, deployments, backups, and an `api-call` escape hatch.
