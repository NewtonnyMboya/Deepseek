import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
test('manifest-only preflight validates declarative SQLite core and private candidate', async () => {
  const result = spawnSync(process.execPath, [path.join(root, 'preflight.mjs'), '--manifest-only'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /MANIFEST PREFLIGHT PASSED/);
  assert.match(result.stdout, /NOT authorized/);
  const fs = await import('node:fs');
  const candidate = JSON.parse(fs.readFileSync(path.join(root, 'wrangler.gateway-candidate.jsonc'), 'utf8'));
  assert.equal(candidate.observability.redact_query_string, true);
  assert.equal(candidate.observability.logs.invocation_logs, false);
  assert.equal(candidate.observability.traces.enabled, false);
});
test('runtime preflight fails closed when no Cloudflare snapshot is supplied', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'preflight.mjs')], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /runtime preflight requires/);
});
test('runtime preflight rejects a snapshot without a provisioned quota-core Worker', async () => {
  const fixture = {
    gateway: {
      script_name: 'ai-engineering-gateway',
      workers_dev: false,
      preview_urls: false,
      routes: [],
      bindings: [{ name: 'DEEPSEEK_API_KEY', type: 'secret_text' }, { name: 'PROJECT_TOKENS', type: 'secret_text' }],
      deployment: { percentage: 100, version_id: 'test-version' }
    },
    quota_core: { exists: false }
  };
  const fs = await import('node:fs');
  const os = await import('node:os');
  const tmp = await import('node:fs/promises');
  const file = path.join(os.tmpdir(), 'gateway-preflight-fixture.json');
  await tmp.writeFile(file, JSON.stringify(fixture));
  try {
    const result = spawnSync(process.execPath, [path.join(root, 'preflight.mjs'), '--snapshot', file], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /quota-core Worker does not exist/);
    assert.match(result.stderr, /PREFLIGHT BLOCKED/);
  } finally { await tmp.unlink(file); }
});
test('quota-core manifest uses declarative exports and no legacy migrations', async () => {
  const fs = await import('node:fs');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'wrangler.quota-core.jsonc'), 'utf8'));
  assert.deepEqual(config.exports.QuotaLimiter, { type: 'durable-object', storage: 'sqlite' });
  assert.equal('migrations' in config, false);
  assert.equal('durable_objects' in config, false);
});
