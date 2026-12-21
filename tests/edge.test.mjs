import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../deploy/edge.mjs";

test("device upgrades retain the WebSocket response and session", async () => {
  const upgraded = {status: 101, webSocket: {}};
  globalThis.fetch = async (upstream, options) => {
    assert.equal(upstream.url, "https://api.example/api/devices?listener=test");
    assert.equal(upstream.headers.get("Upgrade"), "websocket");
    assert.equal(upstream.headers.get("Cookie"), "session=test");
    assert.equal(options.redirect, "manual");
    return upgraded;
  };
  const upgrade = request("/api/devices?listener=test");
  upgrade.headers.set("Upgrade", "websocket");
  assert.equal(await worker.fetch(upgrade, env), upgraded);
});

const env = {API_ORIGIN:"https://api.example", FRONTEND_ORIGIN:"https://static.example"};
const request = path => new Request("https://music.example" + path, {headers:{Cookie:"session=test", Authorization:"Bearer example"}});
test("API redirects keep the session on the API and bypass cache", async () => {
  globalThis.fetch = async (req, options) => {
    assert.equal(req.url, "https://api.example/api/media/stream/3?channel=test");
    assert.equal(req.headers.get("Cookie"), "session=test");
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    return new Response(null, {status:307,headers:{Location:"https://bucket.example/song"}});
  };
  const response = await worker.fetch(request("/api/media/stream/3?channel=test"), env);
  assert.equal(response.status,307);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
});
test("versioned public assets cache without cookies or authorization", async () => {
  const store = new Map();
  globalThis.caches = {default:{
    match: key => store.get(key.url)?.clone(),
    put: async (key, response) => store.set(key.url, response),
  }};
  let count = 0;
  globalThis.fetch = async req => {
    count++;
    assert.equal(req.url, "https://static.example/static/app.js?v=123456abcdef");
    assert.equal(req.headers.get("Cookie"), null);
    assert.equal(req.headers.get("Authorization"), null);
    return new Response("app");
  };
  for (const status of ["MISS","HIT"]) {
    const response = await worker.fetch(request("/static/app.js?v=123456abcdef"), env, {waitUntil(){}});
    assert.equal(response.headers.get("X-TTV-Cache"),status);
    assert.equal(await response.text(),"app");
  }
  assert.equal(count,1);
});

test("Netlify receives the player route and the shared track query", async () => {
  globalThis.fetch = async req => {
    assert.equal(req.url, "https://ttv-music.netlify.app/listen?track=test%3A1");
    assert.equal(req.headers.get("Cookie"), null);
    assert.equal(req.headers.get("Authorization"), null);
    return new Response("player");
  };
  const response = await worker.fetch(request("/listen?track=test%3A1"), {
    ...env, FRONTEND_ORIGIN: "https://ttv-music.netlify.app",
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "player");
});

test("the service worker bypasses Cloudflare and browser caches", async () => {
  globalThis.fetch = async (req, options) => {
    assert.equal(req.url, "https://static.example/sw.js");
    assert.equal(options.cache, "no-store");
    return new Response("worker", {headers: {"Cache-Control": "no-cache"}});
  };
  const response = await worker.fetch(request("/sw.js"), env);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});
