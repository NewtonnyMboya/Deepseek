const MAX_BODY = 256 * 1024;
const MAX_UPSTREAM_BODY = 2 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 4096;
const ALLOWED_PROJECTS = new Set(["infilink", "infinity-automobiles", "infigen"]);
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
});
async function digest(value) { return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
async function constantTimeEqual(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0; for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
async function readBoundedText(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        const error = new Error("request_too_large");
        error.code = "request_too_large";
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
async function readBounded(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = []; let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); throw new Error("upstream_response_too_large"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
export class QuotaLimiter {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS quota_state (
        project TEXT PRIMARY KEY, day_key TEXT NOT NULL, daily_count INTEGER NOT NULL,
        minute_key TEXT NOT NULL, minute_count INTEGER NOT NULL
      )`);
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS quota_reservations (
        request_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL
      )`);
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS quota_usage (
        day_key TEXT PRIMARY KEY, input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0
      )`);
    });
  }
  async fetch(request) {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > 4096) return json({ error: "request_too_large" }, 413);
    let body;
    try {
      body = JSON.parse(await readBoundedText(request, 4096));
    } catch (error) {
      if (error?.code === "request_too_large") return json({ error: "request_too_large" }, 413);
      return json({ error: "invalid_json" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_request" }, 400);
    const now = Date.now();
    const dayKey = new Date(now).toISOString().slice(0, 10);
    const minuteKey = String(Math.floor(now / 60000));
    if (body.action === "reserve") {
      if (typeof body.project !== "string" || !ALLOWED_PROJECTS.has(body.project) || typeof body.request_id !== "string" || body.request_id.length < 1 || body.request_id.length > 128) return json({ error: "invalid_reservation" }, 400);
      const result = this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM quota_reservations WHERE created_at < ?", now - 120000);
        const duplicate = this.ctx.storage.sql.exec("SELECT 1 AS found FROM quota_reservations WHERE request_id = ?", body.request_id).toArray().length > 0;
        if (duplicate) return { allowed: false, reason: "duplicate_request" };
        const active = this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM quota_reservations").one().n;
        if (active >= 2) return { allowed: false, reason: "concurrency_limit" };
        const state = this.ctx.storage.sql.exec("SELECT day_key, daily_count, minute_key, minute_count FROM quota_state WHERE project = ?", body.project).toArray()[0];
        const daily = state?.day_key === dayKey ? state.daily_count : 0;
        const minute = state?.minute_key === minuteKey ? state.minute_count : 0;
        if (daily >= 50) return { allowed: false, reason: "daily_limit" };
        if (minute >= 5) return { allowed: false, reason: "minute_limit" };
        this.ctx.storage.sql.exec(`INSERT INTO quota_state(project,day_key,daily_count,minute_key,minute_count)
          VALUES(?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET
          day_key=excluded.day_key,daily_count=excluded.daily_count,
          minute_key=excluded.minute_key,minute_count=excluded.minute_count`,
          body.project, dayKey, daily + 1, minuteKey, minute + 1);
        this.ctx.storage.sql.exec("INSERT INTO quota_reservations(request_id,created_at) VALUES(?,?)", body.request_id, now);
        return { allowed: true };
      });
      return json(result, result.allowed ? 200 : result.reason === "duplicate_request" ? 409 : 429);
    }
    if (body.action === "release") {
      if (typeof body.request_id !== "string" || body.request_id.length < 1 || body.request_id.length > 128) return json({ error: "invalid_release" }, 400);
      const inputTokens = Number.isSafeInteger(body.input_tokens) && body.input_tokens >= 0 ? body.input_tokens : 0;
      const outputTokens = Number.isSafeInteger(body.output_tokens) && body.output_tokens >= 0 ? body.output_tokens : 0;
      const released = this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM quota_reservations WHERE request_id = ?", body.request_id);
        const deleted = this.ctx.storage.sql.exec("SELECT changes() AS deleted").one().deleted;
        if (deleted !== 1) return false;
        this.ctx.storage.sql.exec(`INSERT INTO quota_usage(day_key,input_tokens,output_tokens,requests)
          VALUES(?,?,?,1) ON CONFLICT(day_key) DO UPDATE SET
          input_tokens=input_tokens+excluded.input_tokens,
          output_tokens=output_tokens+excluded.output_tokens,
          requests=requests+1`, dayKey, inputTokens, outputTokens);
        return true;
      });
      return json({ released });
    }
    if (body.action === "usage") {
      const row = this.ctx.storage.sql.exec("SELECT day_key,input_tokens,output_tokens,requests FROM quota_usage WHERE day_key = ?", dayKey).toArray()[0] || { day_key: dayKey, input_tokens: 0, output_tokens: 0, requests: 0 };
      return json(row);
    }
    return json({ error: "unknown_action" }, 400);
  }
}
function candidateTestPage(nonce) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Private gateway smoke test</title></head>
<body><main><h1>Private gateway smoke test</h1>
<p>This page is protected by Cloudflare Access. The test credential is used only in this page's memory and is never saved.</p>
<form id="test-form">
<label>Candidate project token <input id="token" type="password" autocomplete="off" required minlength="43"></label>
<label>Review task <textarea id="task" required minlength="10" maxlength="80000">Assess whether the DeepSeek engineering gateway is reachable and return a concise integration smoke-test result. Do not claim tests or deployments that were not performed.</textarea></label>
<button type="submit">Run one smoke test</button>
</form><pre id="result" role="status" aria-live="polite"></pre>
<script nonce="${nonce}">
const form=document.getElementById("test-form");
const result=document.getElementById("result");
form.addEventListener("submit",async event=>{
 event.preventDefault();
 const token=document.getElementById("token").value;
 const task=document.getElementById("task").value;
 result.textContent="Request in progress…";
 try {
  const response=await fetch("/v1/review",{method:"POST",headers:{"content-type":"application/json","x-project-id":"infilink","authorization":"Bearer "+token},body:JSON.stringify({task})});
  const body=await response.json();
  result.textContent="HTTP "+response.status+"\\n"+JSON.stringify(body,null,2);
 } catch { result.textContent="Request failed before a valid response was received."; }
 finally { document.getElementById("token").value=""; }
});
</script></main></body></html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/test") {
      if (typeof env.CANDIDATE_TEST_TOKEN !== "string" || env.CANDIDATE_TEST_TOKEN.length < 43) return json({ error: "not_found" }, 404);
      const nonce = crypto.randomUUID().replaceAll("-", "");
      return new Response(candidateTestPage(nonce), { headers: {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY"
      }});
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ status: "ok", provider: "deepseek", configured: Boolean(env.DEEPSEEK_API_KEY && env.PROJECT_TOKENS && env.QUOTA_LIMITER), public_access: "authentication_required" });
    }
    if (request.method !== "POST" || url.pathname !== "/v1/review") return json({ error: "not_found" }, 404);
    if (!env.DEEPSEEK_API_KEY || !env.PROJECT_TOKENS) return json({ error: "gateway_not_configured" }, 503);
    if (!request.headers.get("content-type")?.includes("application/json")) return json({ error: "content_type_must_be_json" }, 415);
    const project = request.headers.get("x-project-id") || "";
    if (!ALLOWED_PROJECTS.has(project)) return json({ error: "unknown_project" }, 403);
    const auth = request.headers.get("authorization") || "";
    if (!auth.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
    let tokens;
    try { tokens = JSON.parse(env.PROJECT_TOKENS); } catch { return json({ error: "gateway_secret_configuration_invalid" }, 503); }
    if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return json({ error: "gateway_secret_configuration_invalid" }, 503);
    const candidateToken = project === "infilink" ? env.CANDIDATE_TEST_TOKEN : undefined;
    const expectedToken = typeof candidateToken === "string" && candidateToken.length >= 43 ? candidateToken : tokens[project];
    if (typeof expectedToken !== "string" || expectedToken.length < 43) return json({ error: "gateway_secret_configuration_invalid" }, 503);
    if (!await constantTimeEqual(auth.slice(7), expectedToken)) return json({ error: "unauthorized" }, 401);
    const length = Number(request.headers.get("content-length") || 0);
    if (length > MAX_BODY) return json({ error: "request_too_large" }, 413);
    let input;
    try {
      const raw = await readBoundedText(request, MAX_BODY);
      input = JSON.parse(raw);
    } catch (error) {
      if (error?.code === "request_too_large") return json({ error: "request_too_large" }, 413);
      return json({ error: "invalid_json" }, 400);
    }
    if (!input || typeof input.task !== "string" || input.task.trim().length < 10 || input.task.length > 80000) return json({ error: "invalid_task_length" }, 400);
    const artifact = typeof input.artifact === "string" ? input.artifact : "";
    if (artifact.length > 160000) return json({ error: "artifact_too_large" }, 400);
    if (!env.QUOTA_LIMITER) return json({ error: "quota_service_unavailable" }, 503);
    const requestId = crypto.randomUUID();
    const limiterId = env.QUOTA_LIMITER.idFromName(project);
    const limiter = env.QUOTA_LIMITER.get(limiterId);
    let reservation;
    try {
      const r = await limiter.fetch("https://quota.internal/reserve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reserve", project, request_id: requestId }) });
      reservation = await r.json();
      if (!r.ok || !reservation.allowed) return json({ error: "quota_exceeded", reason: reservation.reason || "quota_unavailable" }, r.status === 429 ? 429 : 503);
    } catch { return json({ error: "quota_service_unavailable" }, 503); }
    let usage = { prompt_tokens: 0, completion_tokens: 0 };
    try {
      const upstream = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(90000),
        headers: { authorization: "Bearer " + env.DEEPSEEK_API_KEY, "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek-flash", thinking: { type: "enabled" }, reasoning_effort: "high",
          safety_check: { level: "high" }, stream: false, max_tokens: MAX_OUTPUT_TOKENS,
          messages: [
            { role: "system", content: "You are an independent engineering reviewer. Do not execute tools or claim tests were run. Identify assumptions, correctness defects, security risks, missing tests and evidence required. Give severity and concrete remediation. State uncertainty." },
            { role: "user", content: "Review task:\n" + input.task + "\n\nArtifact:\n" + artifact }
          ]
        })
      });
      if (!upstream.ok) {
        const providerStatus = upstream.status;
        const error = providerStatus === 401 || providerStatus === 403 ? "provider_authentication_failed"
          : providerStatus === 402 ? "provider_billing_required"
          : providerStatus === 429 ? "provider_rate_limited"
          : providerStatus === 400 || providerStatus === 422 ? "provider_request_rejected"
          : providerStatus >= 500 ? "provider_unavailable"
          : "upstream_failure";
        return json({ error, provider_status: providerStatus }, providerStatus === 429 ? 503 : 502);
      }
      let data;
      try { data = JSON.parse(await readBounded(upstream, MAX_UPSTREAM_BODY)); } catch { return json({ error: "invalid_upstream_response" }, 502); }
      const review = data?.choices?.[0]?.message?.content;
      if (typeof review !== "string" || !review.trim()) return json({ error: "invalid_upstream_response" }, 502);
      usage = { prompt_tokens: Number.isSafeInteger(data.usage?.prompt_tokens) ? data.usage.prompt_tokens : 0, completion_tokens: Number.isSafeInteger(data.usage?.completion_tokens) ? data.usage.completion_tokens : 0 };
      return json({ provider: "deepseek", model: data.model || "deepseek-flash", review, usage: data.usage || null });
    } catch { return json({ error: "upstream_unavailable" }, 502); }
    finally {
      try {
        await limiter.fetch("https://quota.internal/release", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "release", request_id: requestId, input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens }) });
      } catch { /* reservation expires after 120 seconds; quota remains fail-closed */ }
    }
  }
};
