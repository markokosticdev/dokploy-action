# Changelog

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
