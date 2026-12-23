import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile(new URL("./quota-core-worker.js", import.meta.url), "utf8");
test("quota core exports the existing limiter and exposes no application endpoint", () => {
  assert.match(source, /export\s*\{\s*QuotaLimiter\s*\}\s*from\s*["']\.\/worker\.js["']/);
  assert.match(source, /status:\s*404/);
  assert.doesNotMatch(source, /\/v1\/review|api\.deepseek\.com/);
});
