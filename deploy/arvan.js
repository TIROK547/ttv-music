// Arvan Edge Computing, route tynx.ir/* only.
addEventListener("fetch", event => event.respondWith(serve(event.request)));

async function readRailway(target, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const result = await fetch(target, {...init, signal: controller.signal});
    if (![502, 503, 504].includes(result.status)) return result;
  } catch {
    // A second connection can recover from a stalled upstream.
  } finally {
    clearTimeout(timer);
  }
  return fetch(target, init);
}

async function serve(request) {
  const url = new URL(request.url);
  if (url.protocol === "http:") return Response.redirect("https://tynx.ir" + url.pathname + url.search, 308);
  const path = url.pathname;
  if (path.startsWith("/api/") || path === "/healthz" || path === "/admin") {
    const headers = new Headers(request.headers);
    const origin = headers.get("Origin");
    const socket = headers.get("Upgrade")?.toLowerCase() === "websocket";
    if ((origin && origin !== "https://tynx.ir") || (socket && !origin)) {
      return new Response("Forbidden", {status: 403});
    }
    headers.set("X-Tynx-Site", "https://tynx.ir");
    headers.delete("Host");
    const init = {method: request.method, headers, redirect: "manual"};
    if (!["GET", "HEAD"].includes(request.method)) init.body = request.body;
    const target = "https://api-production-bf1cb17f.up.railway.app" + path + url.search;
    const retry = !socket && ["GET", "HEAD"].includes(request.method) && !path.endsWith("/download-all");
    const res = retry ? await readRailway(target, init) : await fetch(target, init);
    if (socket) return res;
    const reply = new Response(res.body, res);
    reply.headers.set("Cache-Control", "private, no-store");
    return reply;
  }

  if (!["GET", "HEAD"].includes(request.method)) return new Response(null, {status: 405});
  const pages = {"/": "/index.html", "/listen": "/listen.html", "/privacy": "/privacy.html"};
  const file = pages[path] || path;
  const asset = file.startsWith("/static/");
  if (!asset && !["/index.html","/listen.html","/privacy.html","/sw.js","/manifest.webmanifest"].includes(file))
    return new Response("Not found", {status: 404});
  const cache = asset && url.hostname === "tynx.ir" && request.method === "GET" && typeof caches !== "undefined" ? caches.default : null;
  const key = new Request("https://tynx.ir/tynx-259cf0f" + file + url.search);
  if (cache) {
    const hit = await cache.match(key).catch(() => null);
    if (hit) {
      const cached = new Response(hit.body, hit);
      cached.headers.set("X-Tynx-Cache", "HIT");
      return cached;
    }
  }
  const res = await fetch("https://tirok-ttv-music-frontend.s3.ir-central1.arvanstorage.ir/tynx-259cf0f" + file, {method: request.method});
  if (!res.ok) return new Response(null, {status: res.status});
  const reply = new Response(res.body, res);
  reply.headers.set("Cache-Control", asset ? "public, max-age=3600" : "no-cache");
  reply.headers.set("X-Content-Type-Options", "nosniff");
  reply.headers.set("Referrer-Policy", "same-origin");
  if (url.hostname === "tynx.ir") reply.headers.delete("X-Robots-Tag");
  if (file.endsWith(".webmanifest")) reply.headers.set("Content-Type", "application/manifest+json");
  if (cache) {
    reply.headers.set("X-Tynx-Cache", "MISS");
    await cache.put(key, reply.clone()).catch(() => {});
  }
  return reply;
}
