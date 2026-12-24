# Security

## Credentials

- Pass `api-key` from GitHub secrets. The action masks the key with `core.setSecret`.
- Prefer `https://` Dokploy URLs. `http://` is rejected unless `allow-insecure-http` is `true`.
- `github-token` is required only when `comment-on-pr` is enabled. Grant `pull-requests: write`.

## Redaction

Environment values, refresh tokens, passwords, API keys, Bearer tokens, credentialed URLs, and private key blocks are redacted from logs, job summaries, outputs, and pull request comments. Deployment logs attached after a failed wait keep a trailing line window.

## Mutation safety

- Destructive operations require `confirm-destroy: true` unless `dry-run: true`.
- Protected compose IDs, application IDs, and app names cannot be mutated.
- Deploy trigger requests are not retried after they are sent, which avoids duplicate deploys.
- `401` and `403` fail immediately. Trigger calls also fail immediately on `404`.
- Deploy wait and Swarm polling retry transient `404` and SSH/remote-command errors until `wait-timeout`.

## Least privilege

Use a Dokploy API key scoped to the projects the workflow must manage. Keep production compose IDs and app names in the protected denylist inputs for preview and cleanup jobs.

## Supply chain

Pin this action to a full 40-character commit SHA of a tagged release, with a `# v1.0.x` comment on the same line. Do not float on `@v1`. Third-party GitHub Actions in this repository are pinned to full commit SHAs. The runtime bundle is committed at `dist/index.js` with `dist/index.js.map` and `dist/package.json`, and verified in CI. Each sub-action alias loads that bundle from a local `index.js` entrypoint. CI loads the root action and every sub-action through `uses:` so GitHub Actions validates each manifest.
