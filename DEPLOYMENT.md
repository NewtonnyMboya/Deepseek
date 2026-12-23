# Deployment and release gate

## Intended topology

1. A private, route-less Cloudflare Worker named `ai-engineering-quota-core` owns the SQLite Durable Object class `QuotaLimiter`.
2. A separate private gateway candidate binds to that class using `QUOTA_LIMITER`.
3. The gateway reads `DEEPSEEK_API_KEY` and `PROJECT_TOKENS` only from Worker secret bindings.
4. Each project is mapped to its own Durable Object identity. No public route is required for the quota-core Worker.

## Required sequence

1. Confirm that the DeepSeek API credential has been rotated if it may previously have been exposed. Do not make a live provider request until rotation is confirmed.
2. Provision the quota-core Worker from `wrangler.quota-core.jsonc` using a supported, reviewed Cloudflare deployment workflow.
3. Verify that the Durable Object export and SQLite namespace exist and that workers.dev, preview URLs, routes, and custom domains remain disabled.
4. Deploy the gateway candidate from `wrangler.gateway-candidate.jsonc` with strict inheritance of both existing secret bindings. Never read or print secret values.
5. Verify candidate bindings, secret binding types, Durable Object connectivity, logging/privacy settings, and private exposure flags.
6. Run Cloudflare-runtime integration tests and authenticated smoke tests with approved test credentials.
7. Obtain explicit release approval before any traffic shift. Keep the existing production version available for rollback.
8. Re-run post-deployment checks and record the exact version, deployment, tests, and rollback plan.

## Current repository status at initial publication

This repository contains local source, tests, manifests, and deployment guidance. The tests use Node.js SQLite and mocked provider/namespace calls. Wrangler/Miniflare runtime integration is not demonstrated by these tests.

A manifest-only preflight passing is not deployment authorization. Runtime preflight intentionally fails unless supplied with a current sanitized Cloudflare metadata snapshot that confirms the quota-core Worker exists and remains private.

## Safety constraints

- Do not commit secrets, token maps, `.env` files, account identifiers, deployment identifiers, or raw Cloudflare snapshots.
- Do not enable workers.dev, preview URLs, routes, or custom domains during candidate validation.
- Do not route traffic while the quota-core Worker is absent or secret inheritance is unverified.
- Do not call DeepSeek until credential rotation and the applicable data-handling policy are confirmed.
- Treat model output as advisory; independent tests, static/security analysis, and human approval remain required.

## Engineering checkpoint — 2026-12-23

- Branch: `main`.
- Verified source commit: `13fc07d56d2537502b2dd14a6b9ca5df82712d01`.
- GitHub Actions CI run: `51425659948` — completed successfully, including syntax checks, regression tests, and private-manifest validation.
- Local verification at the same commit: 30 tests passed; manifest-only preflight passed; working tree clean.
- The regression suite explicitly rejects missing or non-empty route metadata, incorrect secret binding types, missing active version metadata, and public quota-core exposure.
- These checks validate source and sanitized metadata logic only. They do not demonstrate Cloudflare runtime compatibility.

### Outstanding release blockers

1. The quota-core Worker has not been provisioned or verified in Cloudflare.
2. The Cloudflare account connection was not available through the authorized integration during this checkpoint; no Cloudflare writes were made.
3. Confirmation of DeepSeek API key rotation is still outstanding. Do not send live provider requests before confirmation.
4. Candidate secret inheritance, Durable Object connectivity, and Cloudflare-runtime integration tests remain unverified.
5. No traffic shift or production deployment is authorized.

Resume by restoring eligible Cloudflare account access, confirming credential rotation without sharing secret values, provisioning the route-less quota-core Worker, and collecting a current sanitized runtime snapshot. Re-run runtime preflight and integration tests before requesting release approval.

## Engineering checkpoint — 2026-12-23 (Cloudflare read-only verification)

- Source checkpoint: `7e2cd83c708d90f19ada00d9198d30e7854ba56c`.
- GitHub Actions run: `51426124104` — completed successfully; syntax, regression, and manifest validation steps passed.
- The authorized Cloudflare connection is now available for read-only inspection.
- Account inventory shows the existing gateway Worker, but no `ai-engineering-quota-core` Worker.
- The deployed gateway's verified bindings include only the two secret-text credentials; the required `QUOTA_LIMITER` Durable Object binding is absent.
- Existing production observability settings do not yet meet the candidate privacy target: query-string redaction is disabled and invocation logs are enabled. These production settings were inspected but not changed.
- Secret values were not read. Credential rotation remains unconfirmed.
- No Worker upload, setting update, secret update, deployment, or traffic shift was performed.

### Updated release blockers

1. Provision and verify the private quota-core Worker with its declarative SQLite Durable Object export.
2. Deploy and inspect a gateway candidate with the quota binding and strict secret inheritance; do not replace the live gateway version during validation.
3. Confirm DeepSeek credential rotation without disclosing secret material.
4. Decide and approve the production observability privacy change separately; candidate privacy settings alone do not change the live Worker.
5. Run Cloudflare runtime, Durable Object, quota isolation, authentication, and failure-path tests before release approval.

## Engineering checkpoint — 2026-12-23 (local quota regression verification)

- Pulled `main` on the authorized Android development environment at `/root/Deepseek`; fast-forwarded to the Cloudflare read-only checkpoint.
- `npm test`: **31/31 tests passed**.
- `npm run preflight:manifest`: passed; output explicitly states that this does not authorize runtime deployment.
- Working tree: clean; branch synchronized with `origin/main`.
- Quota unit tests exercise concurrency caps, minute and daily limits, UTC day rollover, idempotent release, usage accounting, per-project Durable Object instance isolation, and stale reservation reclamation.
- Test limitation: these tests use Node.js SQLite and mocked Cloudflare storage/provider behavior. They are not a Cloudflare Workers runtime or production Durable Object integration test.
- No production Cloudflare writes, provider requests, deployments, or traffic changes were performed.

### Remaining work

Prioritize a Cloudflare-compatible runtime integration test harness for the Durable Object and gateway before provisioning. Keep the existing blockers above in force: quota-core provisioning, candidate binding/secret inheritance, API-key rotation confirmation, observability decision, and explicit release approval.
