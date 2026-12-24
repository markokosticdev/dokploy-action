# Ephemeral environments

Use Compose services as pull request or test stacks, then delete them by prefix and TTL.

## Naming

Create preview stacks whose `compose-name` or `app-name` starts with `ephemeral-prefix` (default `preview-`). Example: `preview-42`.

## Expiry

`ephemeral-cleanup` deletes a matching stack when either:

- the env key `expires-at-key` (default `EPHEMERAL_EXPIRES_AT`) is a timestamp in the past, or
- `createdAt` plus `ttl-hours` (default `72`) is in the past

Protected compose IDs and app names are never deleted. Cleanup is destructive, so set `confirm-destroy: true` or `dry-run: true`.

## Suggested workflow

1. On pull request open/update: `compose-ensure`, optional `compose-set-env` with `EPHEMERAL_EXPIRES_AT`, then `compose-deploy`.
2. On pull request close: `compose-destroy` for that preview stack.
3. On a schedule: `preview/cleanup` or `action: ephemeral-cleanup` to remove leftovers.

See [examples/pr-preview.yml](../examples/pr-preview.yml).
