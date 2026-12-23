import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const run = args => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
const validSnapshot = () => ({
  gateway: {
    script_name: 'ai-engineering-gateway',
    workers_dev: false,
    preview_urls: false,
    routes: [],
    bindings: [
      { name: 'DEEPSEEK_API_KEY', type: 'secret_text' },
      { name: 'PROJECT_TOKENS', type: 'secret_text' }
    ],
    deployment: { percentage: 100, version_id: 'test-version' }
  },
  quota_core: {
    exists: true,
    workers_dev: false,
    preview_urls: false,
    routes: []
  }
});

function runSnapshot(snapshot) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gateway-preflight-'));
  const file = path.join(dir, 'snapshot.json');
  try {
    writeFileSync(file, JSON.stringify(snapshot));
    return run(['preflight.mjs', '--snapshot', file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('manifest-only preflight validates private manifests but does not authorize deployment', () => {
  const result = run(['preflight.mjs', '--manifest-only']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /MANIFEST PREFLIGHT PASSED/);
  assert.match(result.stdout, /NOT authorized/);
});

test('runtime preflight fails closed when no Cloudflare snapshot is supplied', () => {
  const result = run(['preflight.mjs']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /runtime preflight requires/);
});

test('runtime preflight rejects a snapshot without a provisioned quota-core Worker', () => {
  const snapshot = validSnapshot();
  snapshot.quota_core.exists = false;
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /quota-core Worker does not exist/);
});

test('runtime preflight accepts complete private exposure metadata', () => {
  const result = runSnapshot(validSnapshot());
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /MANIFEST PREFLIGHT PASSED/);
});

test('runtime preflight rejects missing gateway routes metadata', () => {
  const snapshot = validSnapshot();
  delete snapshot.gateway.routes;
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /production gateway routes not verified empty/);
});

test('runtime preflight rejects non-empty gateway routes', () => {
  const snapshot = validSnapshot();
  snapshot.gateway.routes = ['example.com/*'];
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /production gateway routes not verified empty/);
});

test('runtime preflight rejects missing quota-core routes metadata', () => {
  const snapshot = validSnapshot();
  delete snapshot.quota_core.routes;
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /quota-core routes not verified empty/);
});

test('runtime preflight rejects non-empty quota-core routes', () => {
  const snapshot = validSnapshot();
  snapshot.quota_core.routes = ['example.com/*'];
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /quota-core routes not verified empty/);
});

test('runtime preflight rejects a project credential exposed as a plain text variable', () => {
  const snapshot = validSnapshot();
  snapshot.gateway.bindings[1].type = 'plain_text';
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /production secret binding PROJECT_TOKENS missing or not secret_text/);
});

test('runtime preflight rejects a snapshot without an active version ID', () => {
  const snapshot = validSnapshot();
  delete snapshot.gateway.deployment.version_id;
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /production active version ID missing/);
});

test('runtime preflight rejects public quota-core exposure', () => {
  const snapshot = validSnapshot();
  snapshot.quota_core.workers_dev = true;
  const result = runSnapshot(snapshot);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /quota-core public exposure flags not verified disabled/);
});

test('quota-core manifest uses declarative SQLite exports and no legacy migrations', () => {
  const config = JSON.parse(readFileSync(path.join(root, 'wrangler.quota-core.jsonc'), 'utf8'));
  assert.deepEqual(config.exports.QuotaLimiter, { type: 'durable-object', storage: 'sqlite' });
  assert.equal('migrations' in config, false);
  assert.equal('durable_objects' in config, false);
});

test('quota runtime test manifest is isolated and provisions only a local SQLite Durable Object', () => {
  const config = JSON.parse(readFileSync(path.join(root, 'wrangler.quota-core.test.jsonc'), 'utf8'));
  assert.equal(config.name, 'ai-engineering-quota-core-test');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, []);
  assert.ok(config.durable_objects.bindings.some(binding => binding.name === 'QUOTA_LIMITER' && binding.class_name === 'QuotaLimiter'));
  assert.ok(config.migrations.some(migration => migration.new_sqlite_classes.includes('QuotaLimiter')));
});

test('quota concurrency is isolated by the per-project Durable Object identity', () => {
  const source = readFileSync(path.join(root, 'worker.js'), 'utf8');
  assert.match(source, /idFromName\(project\)/, 'each project must use a distinct Durable Object instance');
  assert.match(source, /const active = this\.ctx\.storage\.sql\.exec\("SELECT COUNT\(\*\) AS n FROM quota_reservations"\)\.one\(\)\.n/);
});
