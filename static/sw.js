const VERSION = new URL(self.location.href).searchParams.get("v");
const SHELL_PREFIX = "tw-shell-";
const SHELL = SHELL_PREFIX + VERSION;
const COVERS = "tw-covers";
const LYRICS = "tw-lyrics";
const MAX_COVERS = 512;
const DEFAULT_AUDIO_LIMIT = 1_000_000_000;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll([
      "/listen", "/manifest.webmanifest",
      "/static/forms.js?v=" + VERSION, "/static/feed.js?v=" + VERSION, "/static/app.js?v=" + VERSION, "/static/community.js?v=" + VERSION, "/static/style.css?v=" + VERSION,
      "/static/listener.css?v=" + VERSION, "/static/glass.js?v=" + VERSION,
      "/static/vendor/liquidgl-3.0.0/shaders.js",
      "/static/vendor/ybouane-1.0.3/GlassRenderer.js", "/static/vendor/ybouane-1.0.3/defaults.js",
      "/static/vendor/ybouane-1.0.3/shaders.js",
      "/static/devices.js?v=" + VERSION,
      "/static/fonts/playfair-display-latin-wght-normal.woff2",
      "/static/fonts/playfair-display-latin-wght-italic.woff2",
      "/static/fonts/dm-sans-latin-wght-normal.woff2",
      "/static/icon.png", "/static/icon.svg", "/static/icon.svg?v=" + VERSION, "/static/minecraft-cover.svg",
      "/static/vice-city.webp", "/static/fonts/vazirmatn-33.003.woff2",
    ].map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(SHELL_PREFIX) && key !== SHELL) await caches.delete(key);
    }
    await openAudioDB().then((db) => applyCacheLimit(db)).catch(() => {});
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/api\/(media\/)?stream\/\d+$/.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) {
    event.respondWith(serveAudio(request, url.pathname.startsWith("/api/media/")));
  } else if (request.method === "GET") {
    if (request.mode === "navigate" && ["/", "/listen"].includes(url.pathname)) {
      event.respondWith(navigate(request));
    } else if (url.pathname.startsWith("/static/") || url.pathname === "/manifest.webmanifest") {
      event.respondWith(caches.match(request, { cacheName: SHELL })
        .catch(() => undefined)
        .then((cached) => cached || fetch(request)));
    } else if (/^\/api\/(media\/)?cover\/\d+$/.test(url.pathname) && url.searchParams.has("channel")) {
      event.respondWith(serveCover(event, url.pathname.startsWith("/api/media/")));
    } else if (/^\/api\/(media\/)?lyrics\/\d+$/.test(url.pathname)) {
      event.respondWith(loadLyrics(url).then((response) => response.clone()));
    }
  }
});

async function navigate(request) {
  const cached = await caches.match("/listen", { cacheName: SHELL }).catch(() => undefined);
  try {
    const response = await fetch(request, { signal: cached ? AbortSignal.timeout?.(4000) : undefined });
    return response.ok ? response : cached || response;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

const pendingLyrics = new Map();
let cacheEpoch = 0;

async function canUseSavedMedia(url) {
  if (self.navigator.onLine === false) return true;
  // A redirect confirms access. If the server can't be reached, use the offline copy.
  try {
    const check = await fetch(url, {
      method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout?.(4000),
    });
    return check.type === "opaqueredirect" || check.ok;
  } catch {
    return true;
  }
}

async function saveCover(cache, request, response) {
  await cache.put(request, response);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, -MAX_COVERS).map((key) => cache.delete(key)));
}

async function serveCover(event, managed) {
  const { request } = event;
  const epoch = cacheEpoch;
  const cache = await caches.open(COVERS).catch(() => null);
  if (!cache) return fetch(request);
  const saved = await cache.match(request).catch(() => undefined);
  if (saved) {
    const allowed = !managed || await canUseSavedMedia(request.url);
    if (epoch !== cacheEpoch) return fetch(request);
    if (allowed) return saved;
    await cache.delete(request).catch(() => {});
  }

  // Inspect the image response before saving; older buckets may only allow ordinary image loads.
  const response = await fetch(request, { mode: "cors", credentials: "same-origin" })
    .catch(() => fetch(request));
  if (epoch === cacheEpoch && response.status === 200 && /^image\//i.test(response.headers.get("Content-Type"))) {
    event.waitUntil(saveCover(cache, request, response.clone()).catch(() => {}));
  }
  return response;
}

function loadLyrics(url) {
  const key = new URL(url);
  key.searchParams.delete("duration");
  if (!pendingLyrics.has(key.href)) {
    const epoch = cacheEpoch;
    const job = (async () => {
      const cache = await caches.open(LYRICS).catch(() => null);
      const cached = await cache?.match(key).catch(() => undefined);
      if (cached && (!key.pathname.includes("/media/") ||
          await canUseSavedMedia(new URL(key.href.replace("/lyrics/", "/stream/"))))) {
        if (epoch === cacheEpoch) return cached;
      }
      const response = await fetch(url);
      if (cache && response.ok) {
        const result = await response.clone().json().catch(() => null);
        if (epoch === cacheEpoch && ["synced", "plain", "instrumental"].includes(result?.status)) {
          await cache.put(key, response.clone()).catch(() => {});
        }
      }
      return response;
    })().finally(() => pendingLyrics.delete(key.href));
    pendingLyrics.set(key.href, job);
  }
  return pendingLyrics.get(key.href);
}

let database;
function openAudioDB() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("tw-offline", 2);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion < 1) {
        request.result.createObjectStore("tracks", { keyPath: "url" });
        request.result.createObjectStore("audio");
      }
      request.result.createObjectStore("settings");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

async function serveAudio(request, managed) {
  const epoch = cacheEpoch;
  let audio, db;
  try {
    db = await openAudioDB();
    audio = await readEntry(db, "audio", request.url);
  } catch {}
  if (!audio) return fetch(request);
  if (managed && !(await canUseSavedMedia(request.url))) {
    await trackWrite(db, ["audio", "tracks"], (tx) => {
      tx.objectStore("audio").delete(request.url);
      tx.objectStore("tracks").delete(request.url);
    }).catch(() => {});
    return fetch(request);
  }
  if (epoch !== cacheEpoch) return fetch(request);
  return audioResponse(audio, request);
}

function audioResponse(audio, request) {
  const size = audio.size;
  const headers = { "Accept-Ranges": "bytes", "Content-Type": audio.type || "audio/mpeg" };
  const range = request.headers.get("Range");
  if (!range || request.method === "HEAD") {
    headers["Content-Length"] = size;
    return new Response(request.method === "HEAD" ? null : audio, { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!match || start > end || start >= size) {
    headers["Content-Range"] = `bytes */${size}`;
    return new Response(null, { status: 416, headers });
  }
  headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  headers["Content-Length"] = end - start + 1;
  return new Response(audio.slice(start, end + 1), { status: 206, headers });
}

function readEntry(db, store, key) {
  return new Promise((resolve, reject) => {
    const lookup = db.transaction(store).objectStore(store).get(key);
    lookup.onsuccess = () => resolve(lookup.result);
    lookup.onerror = () => reject(lookup.error);
  });
}

function trackWrite(db, stores, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    change(tx);
  });
}

const pendingAudio = new Map();
let downloads = Promise.resolve();

async function saveAudio(url, played) {
  const epoch = cacheEpoch;
  const db = await openAudioDB();
  if (epoch !== cacheEpoch) return;
  let track;
  await trackWrite(db, "tracks", (tx) => {
    const tracks = tx.objectStore("tracks");
    const lookup = tracks.get(url);
    lookup.onsuccess = () => {
      track = lookup.result || { url, size: 0, plays: 0 };
      if (played) track.plays++;
      track.lastPlayed = Date.now();
      tracks.put(track);
    };
  });
  if (track.size || epoch !== cacheEpoch || self.navigator.onLine === false) return;
  if (!pendingAudio.has(url)) {
    const job = downloads.then(() => downloadAudio(db, url, epoch)).finally(() => {
      if (pendingAudio.get(url) === job) pendingAudio.delete(url);
    });
    pendingAudio.set(url, job);
    downloads = job.catch(() => {});
  }
  return pendingAudio.get(url);
}

function audioToEvict(saved, limit) {
  let used = saved.reduce((total, track) => total + track.size, 0);
  if (used <= limit) return [];
  const ranked = saved.sort((a, b) => a.plays - b.plays || a.lastPlayed - b.lastPlayed);
  const evicted = [];
  for (const track of ranked) {
    if (used <= limit) break;
    used -= track.size;
    evicted.push(track);
  }
  return evicted;
}

function removeAudio(tx, evicted) {
  for (const track of evicted) {
    tx.objectStore("audio").delete(track.url);
    tx.objectStore("tracks").put({ ...track, size: 0 });
  }
}

async function downloadAudio(db, url, epoch) {
  if (epoch !== cacheEpoch) return;
  const limit = await readEntry(db, "settings", "limit") ?? DEFAULT_AUDIO_LIMIT;
  // Bypass cached partial responses so offline seeking has the whole file.
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout?.(120_000),
  });
  const type = response.headers.get("Content-Type") || "";
  if (response.status !== 200 || !/^(audio\/|video\/|application\/(ogg|octet-stream))/i.test(type) ||
      Number(response.headers.get("Content-Length")) > limit) {
    await response.body?.cancel();
    return;
  }
  const blob = await response.blob();
  const length = Number(response.headers.get("Content-Length"));
  if (!blob.size || (length && !response.headers.get("Content-Encoding") && blob.size !== length) || epoch !== cacheEpoch) return;

  await trackWrite(db, ["tracks", "audio", "settings"], (tx) => {
    const tracks = tx.objectStore("tracks");
    const limitLookup = tx.objectStore("settings").get("limit");
    const lookup = tracks.getAll();
    lookup.onsuccess = () => {
      const currentLimit = limitLookup.result ?? DEFAULT_AUDIO_LIMIT;
      const track = lookup.result.find((entry) => entry.url === url);
      if (!track || track.size || blob.size > currentLimit) return;
      const candidate = { ...track, size: blob.size };
      const saved = lookup.result.filter((entry) => entry.size > 0);
      const evicted = audioToEvict([...saved, candidate], currentLimit);
      if (evicted.includes(candidate)) return;
      removeAudio(tx, evicted);
      tx.objectStore("audio").put(blob, url);
      tracks.put(candidate);
    };
  });
}

function applyCacheLimit(db, limit) {
  return trackWrite(db, ["settings", "tracks", "audio"], (tx) => {
    const settings = tx.objectStore("settings");
    if (limit !== undefined) settings.put(limit, "limit");
    const saved = settings.get("limit");
    saved.onsuccess = () => {
      const currentLimit = saved.result ?? DEFAULT_AUDIO_LIMIT;
      if (currentLimit === Infinity) return;
      const lookup = tx.objectStore("tracks").getAll();
      lookup.onsuccess = () => {
        removeAudio(tx, audioToEvict(lookup.result.filter((track) => track.size > 0), currentLimit));
      };
    };
  });
}

async function cacheLimitMessage(event) {
  const { limit } = event.data;
  const setting = limit !== undefined;
  try {
    const db = await openAudioDB();
    if (setting) {
      if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit <= 0)) throw new Error("Invalid limit");
      await applyCacheLimit(db, limit);
    }
    const saved = await readEntry(db, "settings", "limit");
    event.source?.postMessage({ type: "cache-limit", limit: saved ?? DEFAULT_AUDIO_LIMIT });
  } catch {
    event.source?.postMessage({ type: "cache-limit", failed: true, setting });
  }
}

async function cacheUsage() {
  const db = await openAudioDB();
  const tracks = await new Promise((resolve, reject) => {
    const request = db.transaction("tracks").objectStore("tracks").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let bytes = tracks.reduce((total, track) => total + track.size, 0);
  for (const name of await caches.keys()) {
    if (![SHELL, COVERS, LYRICS, "tw-library"].includes(name)) continue;
    const cache = await caches.open(name);
    for (const key of await cache.keys()) {
      const response = await cache.match(key);
      if (response) bytes += (await response.blob()).size;
    }
  }
  return bytes;
}

// Use complete blobs as the source of truth. Failed and evicted downloads
// still have play counters in "tracks" and must never appear as playable.
async function offlineLibrary(managed) {
  const db = await openAudioDB();
  const tx = db.transaction(["audio", "settings"]);
  const catalog = tx.objectStore("settings").get("catalog");
  const urls = tx.objectStore("audio").getAllKeys();
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  const saved = catalog.result;
  const keys = new Set(urls.result);
  const tracks = [], channels = [];
  if (saved?.managed === managed) {
    for (const track of saved.tracks) {
      if (keys.delete(streamUrl(track, managed))) tracks.push({ ...track, ready: true });
    }
    const ids = new Set(tracks.map(track => track.channel));
    channels.push(...saved.channels.filter(channel => ids.has(channel.id)));
  }
  // Old installs have audio but no cached catalog until their next online visit.
  if (!saved) {
    for (const key of keys) {
      const url = new URL(key);
      const id = url.pathname.split("/").pop();
      const channel = url.searchParams.get("channel");
      if (url.pathname.includes("/media/") !== managed || !/^\d+$/.test(id) || !/^[a-z0-9_]+$/i.test(channel)) continue;
      tracks.push({ id: Number(id), channel, title: "Track " + id, artist: "", date: "", ready: true });
    }
  }
  return {
    tracks, channels, listener: saved?.listener ?? null,
    favorites: saved?.favorites || [], blacklist: saved?.blacklist || [],
  };
}

function streamUrl({ channel, id }, managed) {
  const path = managed ? "/api/media/stream/" : "/api/stream/";
  return new URL(path + id + "?" + new URLSearchParams({ channel }), self.location.origin).href;
}

async function saveCatalog(data) {
  const epoch = cacheEpoch;
  const db = await openAudioDB();
  if (epoch !== cacheEpoch) return;
  await trackWrite(db, ["settings", "tracks", "audio"], (tx) => {
    const settings = tx.objectStore("settings");
    const previous = settings.get("catalog");
    previous.onsuccess = () => {
      const old = previous.result;
      if (old && (old.listener !== data.listener || old.managed !== data.managed)) {
        tx.objectStore("tracks").clear();
        tx.objectStore("audio").clear();
      }
      settings.put(data, "catalog");
    };
  });
}

self.addEventListener("message", (event) => {
  const message = event.data;
  if (message?.type === "offline-library") {
    event.waitUntil(offlineLibrary(message.managed).then(library => event.ports[0].postMessage({ ok: true, library }),
      () => event.ports[0].postMessage({ ok: false })));
    return;
  }
  if (message?.type === "save-catalog") {
    event.waitUntil(saveCatalog(message.catalog));
    return;
  }
  if (event.data?.type === "cache-usage") {
    event.waitUntil(cacheUsage().then((bytes) => event.ports[0]?.postMessage({ ok: true, bytes }),
      () => event.ports[0]?.postMessage({ ok: false })));
    return;
  }
  if (event.data?.type === "clear-cache") {
    cacheEpoch++;
    pendingAudio.clear();
    pendingLyrics.clear();
    downloads = Promise.resolve();
    event.waitUntil(Promise.all([
      caches.delete(COVERS),
      caches.delete(LYRICS),
      openAudioDB().then((db) => trackWrite(db, ["tracks", "audio", "settings"], (tx) => {
        tx.objectStore("settings").delete("catalog");
        tx.objectStore("tracks").clear();
        tx.objectStore("audio").clear();
      })),
    ]).then(() => event.ports[0]?.postMessage({ ok: true }),
      () => event.ports[0]?.postMessage({ ok: false })));
    return;
  }
  if (event.data?.type === "cache-limit") {
    event.waitUntil(cacheLimitMessage(event));
    return;
  }
  if (!["track-played", "preload"].includes(message?.type)) return;
  const { id, channel, duration, managed } = message;
  if (!/^\d+$/.test(id) || !/^[a-z0-9_]+$/i.test(channel)) return;
  const audio = streamUrl(message, managed);
  if (message.type === "preload") {
    event.waitUntil(saveAudio(audio, false).catch(() => {}).finally(() => event.ports[0]?.postMessage({ ok: true })));
    return;
  }
  if (managed) return event.waitUntil(saveAudio(audio, true).catch(() => {}));
  const params = new URLSearchParams({ channel });
  if (duration > 0 && duration <= 86400) params.set("duration", duration);
  const lyrics = new URL(`/api/lyrics/${id}?${params}`, self.location.origin);
  event.waitUntil(Promise.allSettled([saveAudio(audio, true), loadLyrics(lyrics)]));
});
