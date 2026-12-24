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

## Engineering checkpoint — 2026-12-23 (Cloudflare Workers runtime tests)

- Source checkpoint tested: `a969deeb7180aa59aafa3ed7d70aa3ed5a386521`.
- GitHub Actions run: [51427697541](https://github.com/NewtonnyMboya/Deepseek/actions/runs/51427697541) — completed successfully.
- Node.js regression suite: **32/32 passed**.
- Cloudflare Workers runtime suite: **6/6 passed** using `@cloudflare/vitest-plugin` 1.4.0, Vitest 4.1.11, and the local workerd/Miniflare runtime.
- Runtime tests exercised the quota-core Worker 404-only handler, concurrent SQLite Durable Object reservations, minute quota enforcement, separate project-named Durable Object identities, idempotent release and usage accounting, stale reservation cleanup against real simulated DO SQLite storage, invalid project rejection, and method rejection.
- The test-only Wrangler manifest provisions a local SQLite Durable Object with a test migration. It remains route-less, with workers.dev and preview URLs disabled. It is separate from both production manifests.
- Test runtime compatibility date is pinned to 2026-10-13 because the bundled workerd binary in this test toolchain supports dates only through that day. Production manifests remain at 2026-12-23. The tests establish the exercised Durable Object/SQLite behavior on the available runtime, but do not prove exact runtime parity at the newer production compatibility date.
- Manifest preflight passed and explicitly does not authorize deployment.
- No Cloudflare production resources were created or changed; no provider requests, secret reads, deployments, or traffic shifts occurred.

### Remaining release gates

1. Validate both production manifests with a Wrangler dry-run/bundle check without deploying.
2. Upgrade the test runtime when a compatible workerd build supports the production compatibility date, then rerun the suite.
3. Provision and verify the private quota-core Worker and the separate gateway candidate through the authorized Cloudflare integration.
4. Confirm DeepSeek credential rotation without sharing secret material; verify candidate secret inheritance.
5. Resolve and approve production observability privacy settings separately.
6. Complete authenticated gateway smoke tests and explicit release approval before any traffic shift.

## Engineering checkpoint — 2026-12-23 (production bundle dry-runs)

- Source checkpoint: `2d3d36e34ff12b9b86cc105a2e0725f91854e439`.
- GitHub Actions run: [51428172200](https://github.com/NewtonnyMboya/Deepseek/actions/runs/51428172200) — completed successfully.
- Cloudflare Workers runtime suite: **6/6 passed** after upgrading to `@cloudflare/vitest-plugin` 1.13.0; test compatibility date is now 2026-12-17, matching the bundled workerd release's supported date.
- Node.js regression suite and private-manifest preflight passed.
- Wrangler CLI `4.177.0` is now an exact dev dependency. Both production Worker configurations passed `wrangler deploy --dry-run`: the quota-core bundle built, and the gateway candidate bundle resolved its external `QUOTA_LIMITER` Durable Object binding to `ai-engineering-quota-core`.
- These dry-runs performed no deployment or account mutation. They validate configuration parsing and bundling, not the existence of the remote quota-core Worker or its live namespace.
- No Cloudflare production writes, secret reads, DeepSeek API requests, deployments, or traffic changes were performed.

### Release gates still open

1. Upgrade the runtime test toolchain when a workerd release supports the production compatibility date 2026-12-23, then rerun runtime tests at that date.
2. Provision and verify the route-less quota-core Worker through the authorized Cloudflare integration.
3. Deploy and inspect the separate private gateway candidate, including the live Durable Object binding and strict secret inheritance.
4. Confirm DeepSeek credential rotation without sharing secret material.
5. Resolve and approve production observability privacy settings separately.
6. Complete authenticated gateway smoke tests and obtain explicit release approval before any traffic shift.


## Engineering checkpoint — 2026-12-23 (private quota-core provisioned)

- The account-level Workers subdomain prerequisite was created after explicit user authorization. This is an account namespace prerequisite only; it does not make either Worker publicly reachable.
- Provisioned `ai-engineering-quota-core` through the authorized Cloudflare integration from the reviewed `main` source.
- Cloudflare confirmed creation of the `QuotaLimiter` Durable Object export with SQLite storage. Export reconciliation reported the namespace class created and no warnings.
- The quota-core script settings were independently read back: no application bindings; query-string redaction enabled; logs enabled with persistence; invocation logs disabled; traces disabled.
- The quota-core script subdomain settings were independently read back as `enabled=false` and `previews_enabled=false`. No routes or custom domains were configured in the upload metadata.
- The upload created a 100% deployment of the quota-core version. This is an isolated private host deployment only; it does not attach the gateway or shift gateway traffic.
- The existing `ai-engineering-gateway` was re-inspected after provisioning. Its bindings remain the two existing secret-text bindings; `QUOTA_LIMITER` is still absent. Its observability settings remain unchanged, including disabled query-string redaction and enabled invocation logs. No secrets were read or changed.
- The account-level workers.dev subdomain now exists, but both individual Workers remain disabled on workers.dev and preview URLs.

### Remaining release gates

1. Deploy a separate private gateway candidate with `QUOTA_LIMITER` bound to `ai-engineering-quota-core`; strictly verify inheritance of existing secret bindings without reading values.
2. Confirm DeepSeek API-key rotation without disclosing secret material. Do not make live provider requests before confirmation.
3. Decide and approve the production gateway observability privacy change separately; no production settings have been changed.
4. Verify gateway-to-Durable-Object connectivity, authenticated request handling, quota enforcement, provider failure release, and usage accounting against the deployed candidate.
5. Complete authenticated smoke tests and obtain explicit release approval before any traffic shift.



## Engineering checkpoint — 2026-12-23 (private gateway candidate provisioned)

- GitHub Actions for the preceding quota-core documentation checkpoint: run `51429429967` — completed successfully.
- Provisioned `ai-engineering-gateway-candidate` as a separate private Worker from the reviewed `main` source.
- Cloudflare read-back confirms the candidate's `QUOTA_LIMITER` binding targets class `QuotaLimiter` in `ai-engineering-quota-core`.
- Candidate observability read-back confirms query-string redaction enabled, logs enabled/persisted, invocation logs disabled, and traces disabled.
- Candidate workers.dev and preview URLs are both disabled. No routes or custom domains were configured. Its 100% deployment percentage applies only to this separate candidate Worker; it does not shift traffic on `ai-engineering-gateway`.
- Important credential-inheritance finding: Cloudflare `inherit` bindings resolve against an earlier version of the same Worker, not another Worker script. Therefore the production gateway's secret bindings cannot be inherited by this differently named candidate. The candidate currently has no `DEEPSEEK_API_KEY` or `PROJECT_TOKENS` binding. No secret values were read, copied, or changed.
- The existing production gateway remains unchanged and still has no `QUOTA_LIMITER` binding.

### Candidate readiness blockers

1. Provision `DEEPSEEK_API_KEY` and `PROJECT_TOKENS` on the candidate through an approved secure secret-entry path. Do not copy, display, or log secret values in source, chat, or deployment metadata.
2. Confirm DeepSeek API-key rotation before any live provider request.
3. Validate candidate readiness and Durable Object connectivity with approved non-production credentials and authenticated smoke tests.
4. Review the production gateway observability privacy settings separately; candidate settings do not alter production.
5. Obtain explicit release approval before any production traffic shift.


## Engineering checkpoint — 2026-12-23 (quota input hardening and candidate refresh)

- Source checkpoint: `ac6e378f7c196247df19f82bc55b3d79c722d8c1`.
- GitHub Actions run [51429997581](https://github.com/NewtonnyMboya/Deepseek/actions/runs/51429997581) completed successfully. All CI steps passed: syntax checks, Node regression tests, Cloudflare Workers runtime tests, both production bundle dry-runs, and private-manifest preflight.
- Added a 4 KiB bounded request-body reader to the internal Durable Object endpoint, rejects non-object JSON, and validates request ID length.
- Duplicate reservation IDs now return a controlled HTTP 409 instead of surfacing a SQLite uniqueness exception. Duplicate attempts do not consume another quota slot.
- Added Cloudflare runtime regression coverage for oversized/malformed/non-object input and duplicate reservation IDs.
- Android development checkout fast-forwarded to `ac6e378`. Local Node regression suite: **32/32 passed**.
- Local Cloudflare runtime test command could not run because the Android checkout had no installed Vitest binary; `npm ci` is not applicable because this repository does not commit a package lock. The successful GitHub Actions run is the runtime-test evidence for this checkpoint.
- Refreshed the private `ai-engineering-gateway-candidate` deployment from this CI-verified source. Cloudflare read-back confirms the new version is deployed at 100% on the candidate Worker, with the external `QUOTA_LIMITER` binding intact, query-string redaction enabled, invocation logs disabled, and workers.dev/preview URLs disabled.
- The candidate still has no DeepSeek or project-token secret bindings. No secret values were read or changed. No live provider request was made.
- The production gateway was not modified and no production traffic was shifted.

### Remaining blockers

1. Configure candidate secrets through a secure approved secret-entry path; cross-Worker secret inheritance is not supported.
2. Confirm API-key rotation before any live DeepSeek request.
3. Exercise deployed gateway-to-DO connectivity and authenticated request/failure paths once candidate credentials are safely configured.
4. Review production observability privacy separately.
5. Obtain explicit release approval before any traffic shift.


## Engineering checkpoint — 2026-12-23 (deployed topology independently reconciled)

- Cloudflare's deployed architecture inspection independently confirms `ai-engineering-gateway-candidate` has the `QUOTA_LIMITER` resource binding to `ai-engineering-quota-core_QuotaLimiter`.
- Candidate active version: `2bd8d32f-d4e9-4aa8-9f53-fff664822354`; its candidate-only deployment is 100%.
- The candidate's workers.dev endpoint and preview URLs are disabled. The quota-core Worker's workers.dev endpoint and preview URLs are also disabled. No custom domains or routes were found for either Worker.
- Quota-core has its own 100% deployment and is not publicly exposed. The candidate's Durable Object resource binding is the confirmed connection to its exported `QuotaLimiter` class.
- CI for the preceding documentation checkpoint: run `51430454802` — completed successfully.
- This architecture inspection verifies deployed configuration, not request execution or successful quota transactions. The gateway still lacks `DEEPSEEK_API_KEY` and `PROJECT_TOKENS`, so authenticated end-to-end provider tests remain blocked. No credentials or provider calls were attempted.

### Immediate next action

Provision candidate-only secrets through Cloudflare's secure secret-entry workflow. Confirm the DeepSeek key has been rotated before any provider call. Once both steps are complete, run authenticated candidate smoke tests and verify reservation/release/usage behavior before considering any production change.


## Engineering checkpoint — 2026-12-23 (architecture reconciliation CI verified)

- Source checkpoint: `0423734157014c943c801f65910c3638f920caa8`.
- GitHub Actions push run [51430761766](https://github.com/NewtonnyMboya/Deepseek/actions/runs/51430761766) completed successfully.
- This confirms the architecture-reconciliation documentation commit passed the repository CI workflow. It does not add evidence of live request execution, secret provisioning, or provider connectivity.
- Current candidate readiness remains unchanged: the private candidate is bound to the deployed quota-core Durable Object, but candidate-only `DEEPSEEK_API_KEY` and `PROJECT_TOKENS` secret bindings are absent.
- No secret values were read, no provider requests were made, and no production resources or traffic were changed.

### Next safe action

Continue pre-release engineering without opening the credential or production gates: maintain CI-backed source validation, and resume authenticated candidate verification only after candidate secrets are securely provisioned and API-key rotation is confirmed.

## Engineering checkpoint — 2026-12-24 (credential rotation confirmed)

- The user explicitly confirmed that the previous DeepSeek API key was revoked and a replacement key was generated. No credential value was requested, received, stored, or exposed in this conversation.
- This satisfies the credential-rotation confirmation gate only. It does not establish that the replacement key has been provisioned as the candidate Worker's encrypted `DEEPSEEK_API_KEY` secret.
- Candidate-only `DEEPSEEK_API_KEY` and `PROJECT_TOKENS` bindings remain outstanding and must be added through Cloudflare's secure secret-entry workflow. Never place either value in source, chat, logs, or deployment metadata.
- No live DeepSeek request was made. No Cloudflare secret write, production Worker mutation, or traffic shift was performed.
- The candidate remains private and separately deployed with its quota-core Durable Object binding. End-to-end authenticated testing remains blocked until both candidate secrets are securely provisioned.
- The existing production gateway remains unchanged. Production observability privacy review and explicit release approval remain separate gates.
- Last source/CI checkpoint before this note: `1cf250724852608221717a058fff05b9f35454af`; push CI run `51432220518` completed successfully.

## Engineering checkpoint — 2026-12-24 (candidate secret bindings verified)

- User confirmed that the previous DeepSeek API key was revoked and a replacement generated. No key value was requested or received.
- User confirmed that candidate secrets were configured through Cloudflare's secure dashboard workflow.
- Read-only Cloudflare API inspection of the candidate secret metadata confirms exactly the required names and types: `DEEPSEEK_API_KEY` and `PROJECT_TOKENS`, both `secret_text`. Secret values were not retrieved.
- Independent deployed architecture inspection confirms the candidate's `QUOTA_LIMITER` binding targets `QuotaLimiter` in `ai-engineering-quota-core`; candidate deployment is 100% on its own Worker.
- Candidate workers.dev and preview endpoints remain disabled. No routes or custom domains were enabled. Production Worker settings, secrets, deployment, and traffic remain unchanged.
- This verifies presence/type of secret bindings and deployed binding metadata only. It does not prove that the values are correct, that project-token JSON contains valid high-entropy tokens for all three project IDs, or that a live reservation/release succeeds.
- No live DeepSeek request was made. A direct authenticated smoke test is intentionally deferred because the candidate has no private ingress/Cloudflare Access path; enabling a public endpoint solely for testing is not approved.

### Next release-gate work

1. Establish a private test ingress (for example, a Cloudflare Access-protected route with narrowly scoped service credentials) or an approved controlled test harness that does not expose the candidate publicly. Do not enable workers.dev or a public route as a shortcut.
2. Verify project-token map shape and project separation without logging or returning token values.
3. Exercise deployed Durable Object reserve/release/usage behavior and gateway failure-path release through that private test path.
4. Only after candidate verification, review production observability changes and obtain explicit release approval before any traffic shift.


## Candidate browser smoke-test credential (2026-12-24)

The candidate Worker includes a temporary browser smoke-test page at `/test`. It is available only when the candidate-only `CANDIDATE_TEST_TOKEN` secret is configured, and the hostname remains behind the existing Cloudflare Access application. The page submits same-origin requests to `/v1/review`; it does not store the token in browser storage and clears the password field after each request. Its response uses a restrictive Content Security Policy, no-store caching, and no-referrer policy.

### Safe setup

1. Generate a candidate-only token locally on the authorized Android device; do not paste it into ChatGPT, GitHub, issue trackers, or logs:
   ```sh
   umask 077
   openssl rand -hex 32 > "$HOME/.candidate-test-token"
   chmod 600 "$HOME/.candidate-test-token"
   ```
2. In the Cloudflare dashboard, open Worker `ai-engineering-gateway-candidate` → Settings → Variables and Secrets. Add a secret named `CANDIDATE_TEST_TOKEN`; copy the value from the local file directly into the Cloudflare secret editor. Do not change `DEEPSEEK_API_KEY` or `PROJECT_TOKENS`.
3. Deploy the reviewed candidate Worker source from `main`, preserving the existing `DEEPSEEK_API_KEY`, `PROJECT_TOKENS`, and `QUOTA_LIMITER` bindings. Do not deploy to the production Worker.
4. Open `https://ai-test.infilink.co.ke/test`, authenticate through Cloudflare Access, then enter the same local token in the password field and submit a non-sensitive test task.
5. After the smoke test, delete the `CANDIDATE_TEST_TOKEN` secret and securely remove the local file. The existing project token map remains unchanged.

The candidate token temporarily overrides only the `infilink` project credential in this candidate Worker. It is not accepted by production unless separately and explicitly configured there. No Cloudflare Access service token or public bypass is required. A successful HTTP 200 with a non-empty review and usage object is the provider end-to-end pass condition; HTTP 401/503/502 must be treated as a failed test and investigated without logging credentials.
