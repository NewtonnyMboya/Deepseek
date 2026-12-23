import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const makeRequest = (project = "infilink") => new Request("https://gateway.example/v1/review", {
  method: "POST",
  headers: { "content-type": "application/json", "x-project-id": project, authorization: "Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  body: JSON.stringify({ task: "Review this implementation for correctness and safety." })
});
const makeLimiter = (reserveAllowed = true) => {
  const actions = [];
  return {
    actions,
    idFromName: (name) => ({ name }),
    get: () => ({ fetch: async (_url, init) => {
      const body = JSON.parse(init.body); actions.push(body);
      if (body.action === "reserve") return Response.json({ allowed: reserveAllowed, reason: reserveAllowed ? undefined : "daily_limit" }, { status: reserveAllowed ? 200 : 429 });
      return Response.json({ released: true });
    } })
  };
};

test("health endpoint exposes no secret values and reports unconfigured deployment", async () => {
  const r = await worker.fetch(new Request("https://gateway.example/health"), {});
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(b.status, "ok");
  assert.equal(b.configured, false);
  assert.equal(b.public_access, "authentication_required");
  assert.equal(JSON.stringify(b).includes("DEEPSEEK_API_KEY"), false);
});

test("review endpoint fails closed until secrets are provisioned", async () => {
  const r = await worker.fetch(makeRequest(), {});
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: "gateway_not_configured" });
});

test("unknown project is rejected before quota service access", async () => {
  const r = await worker.fetch(makeRequest("unknown"), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: "{}" });
  assert.equal(r.status, 403);
});

test("missing quota binding fails closed", async () => {
  const r = await worker.fetch(makeRequest(), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: JSON.stringify({ infilink: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) });
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: "quota_service_unavailable" });
});

test("quota rejection prevents provider request", async () => {
  const limiter = makeLimiter(false);
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("must not call provider"); };
  try {
    const r = await worker.fetch(makeRequest(), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: JSON.stringify({ infilink: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), QUOTA_LIMITER: limiter });
    assert.equal(r.status, 429);
    assert.equal((await r.json()).reason, "daily_limit");
    assert.equal(providerCalled, false);
    assert.equal(limiter.actions.length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("successful review caps output tokens and releases quota with provider usage", async () => {
  const limiter = makeLimiter(true);
  const originalFetch = globalThis.fetch;
  let sentBody;
  globalThis.fetch = async (_url, init) => {
    sentBody = JSON.parse(init.body);
    return Response.json({ model: "deepseek-flash", choices: [{ message: { content: "Independent review." } }], usage: { prompt_tokens: 123, completion_tokens: 456 } });
  };
  try {
    const r = await worker.fetch(makeRequest(), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: JSON.stringify({ infilink: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), QUOTA_LIMITER: limiter });
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.review, "Independent review.");
    assert.equal(sentBody.max_tokens, 4096);
    assert.equal(limiter.actions.length, 2);
    assert.equal(limiter.actions[1].action, "release");
    assert.equal(limiter.actions[1].input_tokens, 123);
    assert.equal(limiter.actions[1].output_tokens, 456);
  } finally { globalThis.fetch = originalFetch; }
});


test("rejects undersized project tokens before quota reservation", async () => {
  const limiter = makeLimiter(true);
  const r = await worker.fetch(makeRequest(), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: JSON.stringify({ infilink: "short" }), QUOTA_LIMITER: limiter });
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: "gateway_secret_configuration_invalid" });
  assert.equal(limiter.actions.length, 0);
});

test("provider failures release the reservation and record zero token usage", async () => {
  const limiter = makeLimiter(true);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("provider unavailable", { status: 503 });
  try {
    const r = await worker.fetch(makeRequest(), { DEEPSEEK_API_KEY: "configured", PROJECT_TOKENS: JSON.stringify({ infilink: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }), QUOTA_LIMITER: limiter });
    assert.equal(r.status, 502);
    assert.deepEqual(await r.json(), { error: "upstream_failure" });
    assert.equal(limiter.actions.length, 2);
    assert.equal(limiter.actions[1].action, "release");
    assert.equal(limiter.actions[1].input_tokens, 0);
    assert.equal(limiter.actions[1].output_tokens, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects oversized streamed request bodies without a content-length header", async () => {
  const token = "a".repeat(43);
  const body = JSON.stringify({ task: "Review this implementation for correctness and safety.", artifact: "x".repeat(300 * 1024) });
  const request = new Request("https://gateway.example/v1/review", {
    method: "POST",
    headers: { "content-type": "application/json", "x-project-id": "infilink", authorization: "Bearer " + token },
    body
  });
  assert.equal(request.headers.has("content-length"), false);
  const limiter = makeLimiter(true);
  let providerCalled = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("provider must not be called"); };
  try {
    const r = await worker.fetch(request, {
      DEEPSEEK_API_KEY: "configured",
      PROJECT_TOKENS: JSON.stringify({ infilink: token }),
      QUOTA_LIMITER: limiter
    });
    assert.equal(r.status, 413);
    assert.deepEqual(await r.json(), { error: "request_too_large" });
    assert.equal(limiter.actions.length, 0);
    assert.equal(providerCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
