import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const readConfig = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const core = readConfig('wrangler.quota-core.jsonc');
const gateway = readConfig('wrangler.gateway-candidate.jsonc');
const testCore = readConfig('wrangler.quota-core.test.jsonc');
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

check(core.name === 'ai-engineering-quota-core', 'quota-core worker name mismatch');
check(core.main === 'quota-core-worker.js', 'quota-core entrypoint mismatch');
check(core.workers_dev === false && core.preview_urls === false, 'quota-core public exposure flags must both be false');
check(Array.isArray(core.routes) && core.routes.length === 0, 'quota-core routes must be explicitly present and empty');
check(core.exports?.QuotaLimiter?.type === 'durable-object' && core.exports?.QuotaLimiter?.storage === 'sqlite', 'quota-core declarative SQLite Durable Object export missing');
check(!core.migrations, 'new quota-core Worker must use declarative exports, not legacy migrations');
check(testCore.name === 'ai-engineering-quota-core-test' && testCore.main === 'quota-core-worker.js', 'quota-core runtime test Worker identity mismatch');
check(testCore.workers_dev === false && testCore.preview_urls === false, 'quota-core test Worker public exposure flags must both be false');
check(Array.isArray(testCore.routes) && testCore.routes.length === 0, 'quota-core test Worker routes must be explicitly present and empty');
check(testCore.durable_objects?.bindings?.some(b => b.name === 'QUOTA_LIMITER' && b.class_name === 'QuotaLimiter' && !b.script_name), 'quota-core test Durable Object self-binding mismatch');
check(testCore.migrations?.some(m => Array.isArray(m.new_sqlite_classes) && m.new_sqlite_classes.includes('QuotaLimiter')), 'quota-core test Worker SQLite migration missing');
check(gateway.name === 'ai-engineering-gateway-candidate', 'candidate must use a separate script name');
check(gateway.workers_dev === false && gateway.preview_urls === false, 'candidate public exposure flags must both be false');
check(Array.isArray(gateway.routes) && gateway.routes.length === 0, 'candidate routes must be explicitly present and empty');
check(gateway.durable_objects?.bindings?.some(b => b.name === 'QUOTA_LIMITER' && b.class_name === 'QuotaLimiter' && b.script_name === core.name), 'candidate external Durable Object binding mismatch');
check(!gateway.migrations, 'candidate gateway must not declare a Durable Object lifecycle migration');
check(!('vars' in gateway) && !('secrets' in gateway), 'candidate config must not embed runtime secrets or variables');
check(gateway.observability?.redact_query_string === true, 'candidate must redact query strings in observability data');
check(gateway.observability?.logs?.enabled === true && gateway.observability?.logs?.invocation_logs === false, 'candidate must disable request invocation logs while retaining application logs');
check(gateway.observability?.traces?.enabled === false, 'candidate traces must remain disabled until data handling is reviewed');

if (process.argv.includes('--snapshot')) {
  const at = process.argv.indexOf('--snapshot');
  const file = process.argv[at + 1];
  if (!file) failures.push('--snapshot requires a sanitized metadata JSON file');
  else {
    let snap;
    try { snap = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); }
    catch { failures.push('snapshot unreadable or invalid JSON'); }
    if (snap) {
      check(snap.gateway?.script_name === 'ai-engineering-gateway', 'snapshot gateway script identity mismatch');
      check(snap.gateway?.workers_dev === false && snap.gateway?.preview_urls === false, 'production gateway public exposure flags not verified disabled');
      check(Array.isArray(snap.gateway?.routes) && snap.gateway.routes.length === 0, 'production gateway routes not verified empty');
      const bindings = snap.gateway?.bindings || [];
      for (const name of ['DEEPSEEK_API_KEY', 'PROJECT_TOKENS']) {
        check(bindings.some(b => b.name === name && b.type === 'secret_text'), `production secret binding ${name} missing or not secret_text`);
      }
      check(snap.gateway?.deployment?.percentage === 100, 'production deployment allocation is not verified at 100%');
      check(typeof snap.gateway?.deployment?.version_id === 'string' && snap.gateway.deployment.version_id.length > 0, 'production active version ID missing');
      check(snap.quota_core?.exists === true, 'quota-core Worker does not exist');
      if (snap.quota_core?.exists === true) {
        check(snap.quota_core?.workers_dev === false && snap.quota_core?.preview_urls === false, 'quota-core public exposure flags not verified disabled');
        check(Array.isArray(snap.quota_core?.routes) && snap.quota_core.routes.length === 0, 'quota-core routes not verified empty');
      }
    }
  }
} else if (!process.argv.includes('--manifest-only')) {
  failures.push('runtime preflight requires --snapshot <sanitized-cloudflare-metadata.json>; use --manifest-only for local manifest checks');
}

if (failures.length) {
  console.error('PREFLIGHT BLOCKED');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log('MANIFEST PREFLIGHT PASSED');
  console.log('Runtime deployment is NOT authorized by this result.');
}
