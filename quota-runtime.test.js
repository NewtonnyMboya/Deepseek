import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";

function newLimiter(name) {
  const id = env.QUOTA_LIMITER.idFromName(name);
  return env.QUOTA_LIMITER.get(id);
}

async function call(stub, body) {
  const response = await stub.fetch("https://quota.internal/limit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

const unique = (label) => `${label}:${crypto.randomUUID()}`;

describe("QuotaLimiter in the Cloudflare Workers runtime", () => {
  it("runs the quota-core host as a private 404-only Worker", async () => {
    const response = await exports.default.fetch("https://quota-core.invalid/anything");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  it("atomically enforces the two-reservation concurrency ceiling", async () => {
    const stub = newLimiter(unique("infilink"));
    const attempts = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        call(stub, { action: "reserve", project: "infilink", request_id: `parallel-${index}` })
      )
    );
    expect(attempts.filter((item) => item.body.allowed)).toHaveLength(2);
    expect(attempts.filter((item) => item.body.reason === "concurrency_limit")).toHaveLength(6);
  });

  it("enforces the five-reservation minute quota even after release", async () => {
    const stub = newLimiter(unique("infigen"));
    for (let index = 0; index < 5; index += 1) {
      const id = `minute-${index}`;
      expect((await call(stub, { action: "reserve", project: "infigen", request_id: id })).body.allowed).toBe(true);
      expect((await call(stub, { action: "release", request_id: id })).body.released).toBe(true);
    }
    const blocked = await call(stub, { action: "reserve", project: "infigen", request_id: "minute-six" });
    expect(blocked.status).toBe(429);
    expect(blocked.body.reason).toBe("minute_limit");
  });

  it("keeps project Durable Object identities isolated", async () => {
    const suffix = crypto.randomUUID();
    const infilink = newLimiter(`infilink:${suffix}`);
    const infigen = newLimiter(`infigen:${suffix}`);
    for (const [stub, project] of [[infilink, "infilink"], [infigen, "infigen"]]) {
      for (let index = 0; index < 2; index += 1) {
        expect((await call(stub, { action: "reserve", project, request_id: `${project}-${index}` })).body.allowed).toBe(true);
      }
      const blocked = await call(stub, { action: "reserve", project, request_id: `${project}-third` });
      expect(blocked.body.reason).toBe("concurrency_limit");
    }
  });

  it("counts usage only once for a successful release", async () => {
    const stub = newLimiter(unique("infinity-automobiles"));
    expect((await call(stub, { action: "reserve", project: "infinity-automobiles", request_id: "usage-once" })).body.allowed).toBe(true);
    expect((await call(stub, { action: "release", request_id: "usage-once", input_tokens: 17, output_tokens: 23 })).body.released).toBe(true);
    expect((await call(stub, { action: "release", request_id: "usage-once", input_tokens: 170, output_tokens: 230 })).body.released).toBe(false);
    const usage = await call(stub, { action: "usage" });
    expect(usage.body.input_tokens).toBe(17);
    expect(usage.body.output_tokens).toBe(23);
    expect(usage.body.requests).toBe(1);
  });

  it("reclaims expired reservations using actual SQLite Durable Object storage", async () => {
    const stub = newLimiter(unique("infilink-expiry"));
    for (const id of ["stale-a", "stale-b"]) {
      expect((await call(stub, { action: "reserve", project: "infilink", request_id: id })).body.allowed).toBe(true);
    }
    await runInDurableObject(stub, (instance) => {
      instance.ctx.storage.sql.exec("UPDATE quota_reservations SET created_at = ?", Date.now() - 121001);
    });
    const next = await call(stub, { action: "reserve", project: "infilink", request_id: "after-expiry" });
    expect(next.body.allowed).toBe(true);
  });

  it("bounds internal request bodies and rejects non-object JSON", async () => {
    const stub = newLimiter(unique("bounded-input"));
    const oversized = await stub.fetch("https://quota.internal/limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "usage", padding: "x".repeat(5000) })
    });
    expect(oversized.status).toBe(413);
    expect((await oversized.json()).error).toBe("request_too_large");
    const primitive = await call(stub, ["usage"]);
    expect(primitive.status).toBe(400);
    expect(primitive.body.error).toBe("invalid_request");
    const malformed = await stub.fetch("https://quota.internal/limit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{"
    });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error).toBe("invalid_json");
  });

  it("rejects duplicate reservation identifiers without consuming another slot", async () => {
    const stub = newLimiter(unique("duplicate-id"));
    expect((await call(stub, { action: "reserve", project: "infilink", request_id: "same-id" })).body.allowed).toBe(true);
    const duplicate = await call(stub, { action: "reserve", project: "infilink", request_id: "same-id" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.reason).toBe("duplicate_request");
    const second = await call(stub, { action: "reserve", project: "infilink", request_id: "different-id" });
    expect(second.body.allowed).toBe(true);
  });

  it("rejects unsupported projects and non-POST actions", async () => {
    const stub = newLimiter(unique("invalid"));
    const invalid = await call(stub, { action: "reserve", project: "unknown", request_id: "bad-project" });
    expect(invalid.status).toBe(400);
    const method = await stub.fetch("https://quota.internal/limit", { method: "GET" });
    expect(method.status).toBe(405);
  });
});
