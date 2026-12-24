# Operations

Every operation is selected with `action` on the root action. Sub-action aliases preset the operation and accept the same inputs.

Resources can be addressed by ID or by name. Name lookup uses `project-name`, `environment-name`, `compose-name`, `application-name`, and `database-name`.

## Resolution

| Action | Description |
| --- | --- |
| `resolve` | Resolve project, environment, compose, application, or database identifiers |
| `project-list` / `project-get` / `project-ensure` / `project-delete` | Project lifecycle |
| `environment-list` / `environment-get` / `environment-ensure` / `environment-delete` | Environment lifecycle |

## Compose

| Action | Description |
| --- | --- |
| `compose-list` / `compose-get` | Find Compose services |
| `compose-create` / `compose-ensure` / `compose-update` | Create or update a Compose service |
| `compose-set-env` | Render and save Dokploy env values |
| `compose-deploy` | Deploy, wait, optionally verify Swarm and `health-url` |
| `compose-run-command` | Run a custom Compose command or a one-shot service command |
| `compose-start` / `compose-stop` / `compose-cancel` | Runtime control |
| `compose-destroy` | Delete a Compose service (`confirm-destroy` required) |
| `compose-services` / `compose-logs` / `compose-move` | Inspect services, fetch logs, move environments |
| `ephemeral-cleanup` | Delete expired preview Compose stacks |

## Applications

`application-get`, `application-list`, `application-create`, `application-ensure`, `application-update`, `application-set-source`, `application-set-build`, `application-set-env`, `application-deploy`, `application-start`, `application-stop`, `application-reload`, `application-cancel`, `application-delete`, `application-logs`, `application-rollback`, `application-move`.

## Databases

Set `database-type` to `postgres`, `mysql`, `mariadb`, `mongo`, `redis`, or `libsql`.

`database-get`, `database-list`, `database-create`, `database-ensure`, `database-deploy`, `database-start`, `database-stop`, `database-reload`, `database-rebuild`, `database-set-env`, `database-set-external-port`, `database-logs`, `database-delete`.

## Domains

`domain-list`, `domain-generate`, `domain-create`, `domain-ensure`, `domain-update`, `domain-delete`, `domain-validate`.

## Deployments and runtime

`deployment-list`, `deployment-wait`, `deployment-logs`, `deployment-queue`, `rollout-verify`, `container-list`, `preview-deployment-list`, `preview-deployment-redeploy`, `preview-deployment-delete`.

## Add-ons

- Backups: `backup-list`, `backup-get`, `backup-create`, `backup-update`, `backup-delete`, `backup-run`, `backup-files`
- Volume backups: `volume-backup-list`, `volume-backup-get`, `volume-backup-create`, `volume-backup-update`, `volume-backup-delete`, `volume-backup-run`
- Destinations: `destination-list`, `destination-test`
- Schedules: `schedule-list`, `schedule-get`, `schedule-create`, `schedule-update`, `schedule-delete`, `schedule-run`
- Redirects, security, mounts, ports: `redirect-*`, `security-*`, `mount-*`, `port-*`
- Inventory: `registry-list`, `registry-test`, `certificate-list`, `server-list`, `server-get`, `dokploy-health`
- Escape hatch: `api-call` with `procedure`, `http-method`, `query-json`, and `payload`

## Guardrails

- Destructive operations require `confirm-destroy: true` or `dry-run: true`.
- `protected-compose-ids`, `protected-application-ids`, and `protected-app-names` block mutations.
- `expected-app-name` fails the step if the resolved `appName` differs.
- `dry-run: true` returns `status=dry-run` and the planned request.

## Environment values

`compose-set-env`, `application-set-env`, and `database-set-env` parse existing Dokploy env text, merge or replace values, then render:

- `$` becomes `$$`
- JSON objects and arrays stay unquoted; literal newlines inside JSON become `\u000a`
- Multiline / PEM values use `KEY='"…\n…"'`
- Values with spaces, `#`, or quotes are double-quoted
