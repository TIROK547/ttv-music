import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../deploy/edge.mjs";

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
