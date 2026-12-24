# Dokploy Action

GitHub Action for deploying and managing [Dokploy](https://dokploy.com) projects, Docker Compose / Swarm stacks, applications, databases, domains, backups, and ephemeral preview environments.

Use the root action with an `action` selector, or a focused sub-action alias. Both share the same runtime.

```yaml
- uses: markokosticdev/dokploy-action@v1
  with:
    action: compose-deploy
    dokploy-url: ${{ vars.DOKPLOY_URL }}
    api-key: ${{ secrets.DOKPLOY_API_KEY }}
    project-name: platform
    environment-name: production
    compose-name: web
    verify-swarm-rollout: true
```

## Quick start

1. Create a Dokploy API key.
2. Store the instance URL and key as GitHub variables/secrets.
3. Call the action from a workflow. See [`examples/`](examples/) for copy-paste workflows.

Sub-action aliases:

| Alias | Operation |
| --- | --- |
| `markokosticdev/dokploy-action/compose/deploy@v1` | `compose-deploy` |
| `markokosticdev/dokploy-action/compose/ensure@v1` | `compose-ensure` |
| `markokosticdev/dokploy-action/compose/destroy@v1` | `compose-destroy` |
| `markokosticdev/dokploy-action/compose/cleanup-expired@v1` | `ephemeral-cleanup` |
| `markokosticdev/dokploy-action/application/deploy@v1` | `application-deploy` |
| `markokosticdev/dokploy-action/domain/ensure@v1` | `domain-ensure` |
| `markokosticdev/dokploy-action/preview/cleanup@v1` | `ephemeral-cleanup` |

## Examples

- [Compose / Swarm deploy with rollout verification](examples/compose-swarm-deploy.yml)
- [Pull request preview deploy and TTL cleanup](examples/pr-preview.yml)
- [Application deploy](examples/application-deploy.yml)
- [Database backup](examples/database-backup.yml)

## Common inputs

| Input | Default | Purpose |
| --- | --- | --- |
| `action` | required on root | Operation name |
| `dokploy-url` | required | Dokploy base URL |
| `api-key` | required | Dokploy API key |
| `project-id` / `project-name` | | Project selector |
| `environment-id` / `environment-name` | | Environment selector |
| `compose-id` / `compose-name` | | Compose selector |
| `application-id` / `application-name` | | Application selector |
| `wait` | `true` | Wait for deploys and verification |
| `wait-timeout` | `1200` | Wait timeout in seconds |
| `dry-run` | `false` | Plan without mutating |
| `confirm-destroy` | `false` | Required for destructive operations |
| `protected-compose-ids` | | Denylist of compose IDs |
| `protected-app-names` | | Denylist of app names |
| `verify-swarm-rollout` | `false` | Verify the Swarm rollout after compose deploy |
| `rollout-verification` | `service` | `service` inspects Swarm services; `tasks` uses task lists |
| `output-json` | `true` | Emit the redacted `result` output |
| `comment-marker` | `dokploy-action:<action>` | Pull request comment upsert marker |
| `comment-on-pr` | `false` | Upsert a pull request comment |

Full operation reference: [docs/operations.md](docs/operations.md).

## Outputs

| Output | Description |
| --- | --- |
| `status` | `success`, `failed`, `rolled-back`, `timeout`, `skipped`, or `dry-run` |
| `resource-id` | Primary resource ID |
| `resource-type` | Primary resource type |
| `app-name` | Dokploy `appName` |
| `deployment-id` | Deployment ID when a deploy ran |
| `deployment-status` | Final deployment status |
| `url` | First domain URL or generated host URL when available |
| `host` | Generated hostname from `domain-generate` |
| `created` | `true` or `false` from `compose-ensure` |
| `result` | Redacted JSON payload |

Create operations set `resource-id` as soon as Dokploy returns an ID so later cleanup steps can still find the resource if a wait fails.

## Documentation

- [Operations](docs/operations.md)
- [Swarm verification](docs/swarm-verification.md)
- [Ephemeral environments](docs/ephemeral-environments.md)
- [Security](docs/security.md)

## Development

```bash
npm ci
npm run typecheck
npm run lint
npm run build
npm test
```

`dist/index.js`, `dist/index.js.map`, and `dist/package.json` are committed. Each sub-action also commits a local `index.js` entrypoint. CI rebuilds the bundle and fails if the committed `dist/` files are stale.

## License

MIT © 2026 Marko Kostich
