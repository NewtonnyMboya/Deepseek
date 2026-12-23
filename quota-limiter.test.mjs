import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { QuotaLimiter } from "./worker.js";

function makeLimiter() {
  const db = new DatabaseSync(":memory:");
  const sql = { exec(query, ...args) {
    if (/^\s*SELECT/i.test(query)) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows, one: () => {
        if (!rows.length) throw new Error("no rows");
        return rows[0];
      } };
    }
    db.prepare(query).run(...args);
    return { toArray: () => [] };
  } };
  const ctx = {
    storage: {
      sql,
      transactionSync(fn) {
        db.exec("BEGIN IMMEDIATE");
        try { const result = fn(); db.exec("COMMIT"); return result; }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      }
    },
    blockConcurrencyWhile(fn) { return fn(); }
  };
  return new QuotaLimiter(ctx, {});
}
async function call(limiter, body) {
  const response = await limiter.fetch(new Request("https://quota.internal/limit", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }));
  return { status: response.status, body: await response.json() };
}
test("enforces per-project concurrency limit and releases reservations", async () => {
  const limiter = makeLimiter();
  assert.equal((await call(limiter, { action: "reserve", project: "infilink", request_id: "a" })).body.allowed, true);
  assert.equal((await call(limiter, { action: "reserve", project: "infilink", request_id: "b" })).body.allowed, true);
  const blocked = await call(limiter, { action: "reserve", project: "infilink", request_id: "c" });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.reason, "concurrency_limit");
  await call(limiter, { action: "release", request_id: "a", input_tokens: 10, output_tokens: 20 });
  assert.equal((await call(limiter, { action: "reserve", project: "infilink", request_id: "c" })).body.allowed, true);
});
test("enforces five requests per minute", async () => {
  const limiter = makeLimiter();
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(limiter, { action: "reserve", project: "infilink", request_id: String(i) })).body.allowed, true);
    await call(limiter, { action: "release", request_id: String(i) });
  }
  const blocked = await call(limiter, { action: "reserve", project: "infilink", request_id: "sixth" });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.reason, "minute_limit");
});
test("enforces fifty requests per UTC day while allowing the next day", async () => {
  const limiter = makeLimiter();
  const originalNow = Date.now;
  let now = Date.parse("2026-12-23T10:00:00.000Z");
  Date.now = () => now;
  try {
    for (let i = 0; i < 50; i++) {
      const id = String(i);
      const reserved = await call(limiter, { action: "reserve", project: "infilink", request_id: id });
      assert.equal(reserved.body.allowed, true);
      await call(limiter, { action: "release", request_id: id });
      now += 60000;
    }
    const blocked = await call(limiter, { action: "reserve", project: "infilink", request_id: "51" });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.reason, "daily_limit");
    now = Date.parse("2026-12-24T00:00:00.000Z");
    assert.equal((await call(limiter, { action: "reserve", project: "infilink", request_id: "new-day" })).body.allowed, true);
  } finally { Date.now = originalNow; }
});
test("release is idempotent and unknown or expired IDs do not create usage", async () => {
  const limiter = makeLimiter();
  const originalNow = Date.now;
  let now = Date.parse("2026-12-23T10:00:00.000Z");
  Date.now = () => now;
  try {
    await call(limiter, { action: "reserve", project: "infilink", request_id: "once" });
    const first = await call(limiter, { action: "release", request_id: "once", input_tokens: 7, output_tokens: 9 });
    const duplicate = await call(limiter, { action: "release", request_id: "once", input_tokens: 700, output_tokens: 900 });
    const unknown = await call(limiter, { action: "release", request_id: "never-reserved", input_tokens: 50, output_tokens: 60 });
    assert.equal(first.body.released, true);
    assert.equal(duplicate.body.released, false);
    assert.equal(unknown.body.released, false);
    await call(limiter, { action: "reserve", project: "infilink", request_id: "expires" });
    now += 121000;
    await call(limiter, { action: "reserve", project: "infilink", request_id: "replacement" });
    const expiredRelease = await call(limiter, { action: "release", request_id: "expires", input_tokens: 1000, output_tokens: 1000 });
    assert.equal(expiredRelease.body.released, false);
    const usage = await call(limiter, { action: "usage" });
    assert.equal(usage.body.input_tokens, 7);
    assert.equal(usage.body.output_tokens, 9);
    assert.equal(usage.body.requests, 1);
  } finally { Date.now = originalNow; }
});
test("records token usage and isolates project Durable Objects", async () => {
  const first = makeLimiter();
  const second = makeLimiter();
  await call(first, { action: "reserve", project: "infilink", request_id: "x" });
  await call(first, { action: "release", request_id: "x", input_tokens: 321, output_tokens: 654 });
  const usage = await call(first, { action: "usage" });
  assert.equal(usage.body.input_tokens, 321);
  assert.equal(usage.body.output_tokens, 654);
  assert.equal(usage.body.requests, 1);
  assert.equal((await call(second, { action: "reserve", project: "infigen", request_id: "y" })).body.allowed, true);
});
test("reclaims stale in-flight reservations after timeout", async () => {
  const limiter = makeLimiter();
  const originalNow = Date.now;
  let now = Date.parse("2026-12-23T10:00:00.000Z");
  Date.now = () => now;
  try {
    await call(limiter, { action: "reserve", project: "infilink", request_id: "old-1" });
    await call(limiter, { action: "reserve", project: "infilink", request_id: "old-2" });
    now += 121000;
    const next = await call(limiter, { action: "reserve", project: "infilink", request_id: "fresh" });
    assert.equal(next.body.allowed, true);
  } finally { Date.now = originalNow; }
});
