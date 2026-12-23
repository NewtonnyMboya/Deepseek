// Private Durable Object host. The quota namespace is exported by this Worker;
// this fetch handler deliberately exposes no application endpoint.
export { QuotaLimiter } from "./worker.js";
export default {
  async fetch() {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
};
