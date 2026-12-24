# Operations

Every operation is selected with `action` on the root action. Sub-action aliases preset the operation and accept the same inputs.

Resources can be addressed by ID or by name. Name lookup uses `project-name`, `environment-name`, `compose-name`, `application-name`, and `database-name`. Compose lookup also accepts the Dokploy random `appName` suffix and optional `description-match`.

## Shared inputs

| Input | Default | Purpose |
| --- | --- | --- |
| `wait` / `wait-timeout` / `poll-interval` | `true` / `1200` / `10` | Wait for deploys and verification |
| `health-url` / `health-timeout` / `health-expected-status` | / wait-timeout / `200` | Optional HTTP check after deploy |
| `output-json` | `true` | Emit the `result` output |
| `comment-marker` | `dokploy-action:<action>` | Pull request comment upsert marker |
| `env-merge-mode` | `merge` | `replace`, `merge`, `merge-keep-existing-keys`, or `delete` |
| `match-by` / `match-suffix-pattern` | `name-or-app-name` / `-[A-Za-z0-9]{6}$` | Compose name lookup |
| `description-match` | | Filter compose records by description metadata |
| `protected-*` / `confirm-destroy` / `dry-run` | | Mutation guardrails |

## Resolution

| Action | How to use |
| --- | --- |
| `resolve` | Provide any combination of project, environment, compose, application, or database selectors. Returns the resolved IDs. |
| `project-list` | No extra inputs. |
| `project-get` | `project-id` or `project-name`. |
| `project-ensure` | `project-name`, optional `description` and `env`. |
| `project-delete` | Project selector plus `confirm-destroy`. |
| `environment-list` | Project selector. |
| `environment-get` | `environment-id`, or `environment-name` with a project selector. |
| `environment-ensure` | Project selector and `environment-name`. |
| `environment-delete` | Environment selector plus `confirm-destroy`. |

## Compose

| Action | How to use |
| --- | --- |
| `compose-list` | Optional project/environment selectors and `search`. |
| `compose-get` | `compose-id` or `compose-name`. |
| `compose-create` | Environment selector, `compose-name`, and source fields. GitHub source needs `owner`, `repository`, `github-id`, `branch`, and usually `compose-path`. |
| `compose-ensure` | Same selectors as get/create. Updates GitHub source fields, compose file, and env when the stack already exists. Matches Dokploy `appName` suffixes and `description-match`. Emits `created` as `true` or `false`. |
| `compose-update` | Compose selector. Persists `owner`, `repository`, `github-id`, `branch`, `auto-deploy`, `compose-path`, and `pull-images`. |
| `compose-set-env` | Compose selector plus `env` or `env-json`. Use `env-merge-mode`. |
| `compose-deploy` | Compose selector. Waits for a new deployment. Compose fallback treats `composeStatus` `done` or `idle` as success and `error` as failure. Optional Swarm verification and `health-url`. Deploy wait and Swarm wait share one `wait-timeout` deadline. |
| `compose-run-command` | Compose selector and `command`. Service-level commands also need `service-name`. |
| `compose-start` / `compose-stop` / `compose-cancel` | Compose selector. |
| `compose-destroy` | Compose selector plus `confirm-destroy`. `delete-volumes` defaults to `true`. Optional `down-before-delete`, `down-command`, `restore-command`, and `ignore-missing`. |
| `compose-services` | Compose selector. Calls `compose.loadServices`. |
| `compose-logs` | Compose selector. `container-id` is optional; otherwise resolve with `service-name` or `container-name-pattern`. Optional `log-file`. |
| `compose-move` | Compose selector and `target-environment-id`. |
| `ephemeral-cleanup` | `ephemeral-prefix`, optional `description-match`. Deletes stacks whose description `expiresAt` is in the past. See [ephemeral environments](ephemeral-environments.md). |

## Applications

| Action | How to use |
| --- | --- |
| `application-get` / `application-list` | Application selector or project/environment selectors. |
| `application-create` / `application-ensure` / `application-update` | Environment selector and `application-name`. |
| `application-set-source` | `source-type` plus the matching provider fields (`owner`/`repository`/`branch`/`github-id` for GitHub). |
| `application-set-build` | `build-type` and Dockerfile/build-path fields as needed. |
| `application-set-env` | Application selector plus `env` or `env-json`. |
| `application-deploy` | Application selector. Optional `redeploy`, `wait`, and `health-url`. |
| `application-start` / `stop` / `reload` / `cancel` | Application selector. |
| `application-delete` | Application selector plus `confirm-destroy`. |
| `application-logs` | Application selector, optional `tail` and `search`. |
| `application-rollback` | Application selector and `rollback-id`. |
| `application-move` | Application selector and `target-environment-id`. |

## Databases

Set `database-type` to `postgres`, `mysql`, `mariadb`, `mongo`, `redis`, or `libsql`. libsql has no search endpoint, so name lookup walks project and environment `libsql` lists.

| Action | How to use |
| --- | --- |
| `database-get` / `database-list` | `database-type` and `database-id` or `database-name`. |
| `database-create` / `database-ensure` | Environment selector, `database-type`, `database-name`, and engine credentials. |
| `database-deploy` / `start` / `stop` / `reload` / `rebuild` | Database selector. |
| `database-set-env` | Database selector plus `env` or `env-json`. |
| `database-set-external-port` | Database selector and `external-port`. |
| `database-logs` | Database selector, optional `tail`. |
| `database-delete` | Database selector plus `confirm-destroy`. |

## Domains

| Action | How to use |
| --- | --- |
| `domain-list` | Compose or application selector. |
| `domain-generate` | `app-name`. Emits `host`, `url`, and `result`. |
| `domain-create` / `domain-ensure` | `host` plus compose or application selector. Optional `path`, `port`, `https`, `certificate-type`, `service-name`. |
| `domain-update` | `domain-id` and the fields to change. |
| `domain-delete` | `domain-id` plus `confirm-destroy`. |
| `domain-validate` | `domain-id` or `host`. |

## Deployments and runtime

| Action | How to use |
| --- | --- |
| `deployment-list` | Compose or application selector. |
| `deployment-wait` | `deployment-id` plus compose or application selector. |
| `deployment-logs` | `deployment-id`, optional `tail`. |
| `deployment-queue` | No extra inputs. |
| `rollout-verify` | `app-name` or a resolved compose target. Honors `rollout-verification`, `swarm-services`, `expected-image`, and `expected-image-services`. |
| `container-list` | `app-name` or a resolved compose target. |
| `preview-deployment-list` | Application selector. |
| `preview-deployment-redeploy` / `preview-deployment-delete` | `preview-deployment-id`. Delete requires `confirm-destroy`. |

## Add-ons

- Backups: `backup-list`, `backup-get`, `backup-create`, `backup-update`, `backup-delete`, `backup-run`, `backup-files`. Provide the parent resource ID and backup fields such as `destination-id`, `schedule`, and `database-type`.
- Volume backups: `volume-backup-list`, `volume-backup-get`, `volume-backup-create`, `volume-backup-update`, `volume-backup-delete`, `volume-backup-run`.
- Destinations: `destination-list`, `destination-test`.
- Schedules: `schedule-list`, `schedule-get`, `schedule-create`, `schedule-update`, `schedule-delete`, `schedule-run`.
- Redirects, security, mounts, ports: the matching `*-list/get/create/update/delete` actions with the parent resource ID.
- Inventory: `registry-list`, `registry-test`, `certificate-list`, `server-list`, `server-get`, `dokploy-health`.
- Escape hatch: `api-call` with `procedure`, `http-method`, `query-json`, and `payload`.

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
- `merge-keep-existing-keys` adds new keys and leaves existing keys unchanged
