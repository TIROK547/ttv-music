// Route the same public origin to static Netlify pages and the active API.
// Keep redirects manual so cookies and authorization never follow S3 links.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const dynamic = url.pathname.startsWith("/api/") || url.pathname === "/admin" || url.pathname === "/healthz";
    const target = new URL(dynamic ? (env.API_ORIGIN || 'https://api-production-bf1cb17f.up.railway.app') : (env.FRONTEND_ORIGIN || 'https://ttv-music.netlify.app'));
    target.pathname = url.pathname;
    target.search = url.search;
    const upstream = new Request(target, request);
    upstream.headers.delete("Host");
    if (dynamic) {
      if (url.pathname === "/api/devices" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        return fetch(upstream, { redirect: "manual" });
      }
      const response = await fetch(upstream, { redirect: "manual", cache: "no-store" });
      const reply = new Response(response.body, response);
      reply.headers.set("Cache-Control", "private, no-store");
      return reply;
    }
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, {status: 405});
    upstream.headers.delete("Cookie");
    upstream.headers.delete("Authorization");
    const asset = url.pathname.startsWith("/static/");
    const cacheable = asset && request.method === "GET" && !request.headers.has("Range");
    const key = new Request(url, {method: "GET"});
    if (cacheable) {
      const hit = await caches.default.match(key);
      if (hit) {
        const reply = new Response(hit.body, hit);
        reply.headers.set("X-TTV-Cache", "HIT");
        return reply;
      }
    }
    const serviceWorker = url.pathname === "/sw.js";
    const options = {redirect: "manual"};
    if (serviceWorker) options.cache = "no-store";
    const response = await fetch(upstream, options);
    const reply = new Response(response.body, response);
    if (serviceWorker) reply.headers.set("Cache-Control", "no-store");
    const location = reply.headers.get("Location");
    if (location) {
      const next = new URL(location, target);
      if (next.origin === target.origin) reply.headers.set("Location", url.origin + next.pathname + next.search);
    }
    if (cacheable && reply.status === 200 && !reply.headers.has("Set-Cookie")) {
      const versioned = /^[a-f0-9]{12}$/.test(url.searchParams.get("v") || "");
      reply.headers.set("Cache-Control", versioned ? "public, max-age=31536000, immutable" : "public, max-age=3600");
      reply.headers.set("X-TTV-Cache", "MISS");
      ctx.waitUntil(caches.default.put(key, reply.clone()));
    }
    return reply;
  }
};
