# Ephemeral environments

Use Compose services as pull request or test stacks, then delete them from description metadata.

## Naming

Create preview stacks whose `compose-name` or `app-name` starts with `ephemeral-prefix` (default `preview-`). Example: `preview-42`. Dokploy may append a random `appName` suffix such as `preview-42-ab12cd`. Lookup accepts that suffix through `match-suffix-pattern`.

## Description metadata

Store lifecycle fields in the compose `description` as newline `key=value` lines or as a semicolon-separated list:

```text
kind=preview
branch=feature-login
expiresAt=2026-12-27T15:00:00Z
```

```text
expiresAt=2026-12-27T15:00:00Z; branch=feature-login; kind=preview; uid=pr-42
```

`ephemeral-cleanup` deletes a matching stack only when `expiresAt` is a timestamp in the past. Optional filters:

- `description-match: kind=preview`
- `description-match: branch=feature-login`

If `expiresAt` is missing, the stack is skipped when `skip-without-expiry` is `true` (the default). Cleanup does not delete a stack just because `createdAt` plus `ttl-hours` has elapsed. `ttl-hours` is only a convenience for workflows that compute a future `expiresAt` when the stack is created.

Protected compose IDs and app names are never deleted. Cleanup is destructive, so set `confirm-destroy: true` or `dry-run: true`. Set `down-before-delete: true` to run the compose down command, wait for that deploy, restore the previous command, and then delete the stack.

## Suggested workflow

1. On pull request open/update: compute a future ISO timestamp, `compose-ensure` with description metadata, then `compose-deploy`.
2. On pull request close: `compose-destroy` for that preview stack.
3. On a schedule: `preview/cleanup` or `action: ephemeral-cleanup` to remove leftovers whose `expiresAt` has passed.

See [examples/pr-preview.yml](../examples/pr-preview.yml).
