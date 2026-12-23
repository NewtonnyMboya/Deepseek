# Shared AI Engineering Gateway

A private, multi-project DeepSeek review gateway for INFILINK, Infinity Automobiles, and InfiGen.

## Components

- `worker.js`: Cloudflare Worker API, project-token authentication, request validation, DeepSeek review requests, and quota reservations.
- `quota-core-worker.js`: route-less Worker that exports the SQLite Durable Object class.
- `server.mjs`: localhost-only Node.js integration server for development; not a production substitute for the Cloudflare quota-backed Worker.
- `wrangler.quota-core.jsonc`: isolated quota-core Worker manifest.
- `wrangler.gateway-candidate.jsonc`: private gateway candidate manifest with an external Durable Object binding and conservative observability defaults.
- `preflight.mjs`: manifest and sanitized runtime-snapshot validation.
- `*.test.mjs`: unit and regression tests.

## Security and operational properties

- Project allowlist: `infilink`, `infinity-automobiles`, and `infigen`.
- Per-project bearer credentials are read from the `PROJECT_TOKENS` secret; the DeepSeek credential is read from `DEEPSEEK_API_KEY`.
- Never commit secret values, local `.env` files, project tokens, provider keys, or runtime snapshots.
- Project tokens must be independently generated with a cryptographically secure random generator and kept server-side.
- Request body limit: 256 KiB; upstream response limit: 2 MiB; upstream timeout: 90 seconds.
- Output token ceiling: 4,096.
- Quotas: 50 accepted reservations/project/UTC day, 5/project/minute, and 2 concurrent reservations/project.
- Quota reservations expire after 120 seconds. Provider failures consume an accepted request reservation; usage totals are recorded only after a successful reservation release.
- Quota service is fail-closed when its Durable Object binding is unavailable.
- The gateway does not execute code, invoke tools, modify repositories, or deploy projects. DeepSeek output is advisory and requires independent verification.

## Local verification

Requires a recent Node.js runtime with `node:sqlite` support for the Durable Object unit-test adapter.

```sh
node --check worker.js
node --check quota-core-worker.js
node --check server.mjs
node --check preflight.mjs
node --test *.test.mjs
node preflight.mjs --manifest-only
```

The quota tests use a local SQLite adapter and mocked provider/namespace calls. They do not prove compatibility with a live Cloudflare runtime. Install and use Wrangler/Miniflare in a controlled development environment for runtime integration testing before deployment.

## Configuration

Provision `DEEPSEEK_API_KEY` and `PROJECT_TOKENS` as Cloudflare Worker secrets through the Cloudflare dashboard or an approved secret-management workflow. Do not place values in source control, browser code, mobile apps, logs, or chat.

The gateway candidate manifest intentionally has no routes, workers.dev hostname, or preview URLs. Keep it private until runtime integration tests, secret inheritance, quota-core provisioning, credential rotation, and a separately approved deployment review are complete.

## Deployment gate

The separate `ai-engineering-quota-core` Worker must be provisioned and verified before a candidate gateway can serve requests. The candidate must inherit the existing secret bindings using the supported strict mechanism. No traffic shift is authorized by a passing manifest-only preflight. A runtime snapshot must be current, sanitized, and independently checked.

See [DEPLOYMENT.md](DEPLOYMENT.md) for the controlled deployment sequence and known blockers.
