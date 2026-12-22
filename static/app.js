const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const LS = {
  get(k, d) {
    try {
      const v = localStorage.getItem("tw_" + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("tw_" + k, JSON.stringify(v));
    } catch {}
  },
};
const CFG = Object.assign(
  {
    name: "tynx",
    channels: [],
    legacyChannel: "",
    theme: "system",
    footerText: "",
    footerLinks: [],
  },
  window.__CFG || {},
);
const appVersion = document.currentScript.dataset.version;
const offlineWorker = navigator.serviceWorker
  ?.register("/sw.js?v=" + appVersion)
  .then(() => navigator.serviceWorker.ready)
  .then((registration) => registration.active)
  .catch(() => navigator.serviceWorker.controller);
const REDUCED = matchMedia("(prefers-reduced-motion:reduce)").matches;
const MONO = 'ui-monospace,Menlo,Consolas,"Courier New",monospace';

/* ---------- themes ---------- */
const TH = {
  dark: { viz: ["bars", "wave", "blob", "off"], band: 0.85 },
  light: { viz: ["bars", "wave", "blob", "off"], band: 0.85 },
  terminal: { viz: ["ascii", "scope", "blob", "off"], band: 0.74, pixelArt: true },
  spotify: { viz: ["bars", "blob", "off"], band: 0.89 },
  cyberpunk: { viz: ["bars", "ring", "wave", "blob", "off"], city: true },
  study: { viz: ["calm", "blob", "off"] },
  arcade: { viz: ["ascii", "scope", "blob", "off"], band: 0.82, pixelArt: true },
  minecraft: { viz: ["bars", "scope", "blob", "off"], band: 0.78, artwork: "/static/minecraft-cover.svg" },
  omarchy: { viz: ["scope", "ascii", "blob", "off"], band: 0.78 },
  windows11: { viz: ["wave", "calm", "blob", "off"] },
  vicecity: { viz: ["wave", "bars", "blob", "off"], artwork: "/static/vice-city.webp" },
};
const THEMES = Object.keys(TH);
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const resolveTheme = (n) => n === "system" ? (systemDark.matches ? "dark" : "light") : n;

/* ---------- icons ---------- */
const IC = {
  devices: ["M12 16H3V4h16v3M5 20h6m4-10h7v11h-7zM18 18h1"],
  note: ["M9 18V5l12-2v13M9 18a3 2 0 1 1-6 0 3 2 0 1 1 6 0m12-2a3 2 0 1 1-6 0 3 2 0 1 1 6 0"],
  home: ["m3 10 9-7 9 7v10H3zM9 20v-6h6v6"],
  spark: ["m12 2 2.5 7.5 7.5 2.5-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z"],
  forward: ["M4 12h15m-6-6 6 6-6 6"],
  library: ["M3 7h18v13H3zM5 4h14M9 12h6"],
  profile: ["M4 21a8 8 0 0 1 16 0M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0"],
  bell: ["M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"],
  explore: ["M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-6-4-2.5 5.5L8 16l2.5-5.5L16 8Z"],
  settings: ["M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-6 0v6"],
  controls: ["M3 5h4m4 0h10M3 12h10m4 0h4M3 19h4m4 0h10M11 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0m6 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m-6 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0"],
  theme: ["M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m0 2v16a8 8 0 0 0 0-16", 1],
  playlist: ["M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2"],
  storage: ["M3 6a9 4 0 1 0 18 0 9 4 0 1 0-18 0v12a9 4 0 0 0 18 0V6M3 12a9 4 0 0 0 18 0"],
  sound: ["M3 10v4m5-9v14m5-17v20m5-16v12m4-8v4"],
  moon: ["M21 15A9.5 9.5 0 0 1 9 3a9.5 9.5 0 1 0 12 12Z"],
  replay: ["M3 4v6h6M3 10a9 9 0 1 1 2 8"],
  appleMusic: ["M7 1h10q6 0 6 6v10q0 6-6 6H7q-6 0-6-6V7q0-6 6-6ZM17.5 5l-9 1.8v9l-1.6.3c-3.1.6-2.5 4.5.7 3.8 1.5-.3 2.2-1.1 2.2-2.7V10l6.4-1.3v5.5l-1.6.3c-3.1.6-2.5 4.5.7 3.8 1.5-.3 2.2-1.1 2.2-2.7Z", 1],
  spotify: ["M12 1a11 11 0 1 1 0 22 11 11 0 1 1 0-22ZM5 7.7a1 1 0 0 0 .6 2c4.4-1.3 9.5-.8 13 1.2a1 1 0 0 0 1-1.8C15.7 6.8 10 6.3 5 7.7Zm.9 3.7a.87.87 0 0 0 .5 1.67c3.7-1.1 7.6-.7 10.7 1.1a.87.87 0 0 0 .9-1.5c-3.5-2-8-2.5-12.1-1.27Zm.7 3.5a.7.7 0 0 0 .35 1.36c3.5-.8 6.4-.5 9 .96a.7.7 0 0 0 .7-1.22c-2.9-1.7-6.3-2-10.05-1.1Z", 1],
  soundcloud: ["M1 13h1v4H1zm2-2h1v7H3zm2-2h1v9H5zm2 1h1v8H7zm2-3h1v11H9zm2-.7a6 6 0 0 1 8.3 5.2A3.3 3.3 0 1 1 20 18h-9Z", 1],
  youtubeMusic: ["M12 1a11 11 0 1 1 0 22 11 11 0 1 1 0-22Zm0 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14Zm0 1a6 6 0 1 1 0 12 6 6 0 1 1 0-12Zm-2 2.5v7l6-3.5Z", 1],
  telegram: ["M3 11 21 4l-4 16-6-5-3 3v-6l9-5"],
  menu: ["M4 6h16M4 12h16M4 18h16"],
  close: ["m6 6 12 12M18 6 6 18"],
  search: ["M21 21l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 1 1 14 0"],
  play: ["M8 5v14l11-7z", 1],
  pause: ["M6 5h4v14H6zM14 5h4v14h-4z", 1],
  prev: ["M6 5h2v14H6zM20 5v14L9 12z", 1],
  next: ["M16 5h2v14h-2zM4 5v14l11-7z", 1],
  shuf: ["M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"],
  rep: [
    "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3",
  ],
  heart: [
    "M12 21s-8-5.5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.5-8 11-8 11z",
  ],
  lyrics: ["M4 6h16M4 12h10M4 18h14"],
  viz: ["M5 20V10M10 20V4M15 20v-8M20 20V8"],
  expand: ["M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"],
  minimize: ["m5 9 7 7 7-7"],
  left: ["m15 6-6 6 6 6"],
  right: ["m9 6 6 6-6 6"],
  more: ["M5 12h.01M12 12h.01M19 12h.01"],
  block: ["M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM5 5l14 14"],
  share: ["M16 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m0 14a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M3 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0m5-1 8-5m-8 7 8 5"],
  dl: ["M12 3v12m0 0-4-4m4 4 4-4M4 21h16"],
  vol: ["M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"],
  mute: ["M4 9v6h4l5 4V5L8 9H4zM17 9l5 6M22 9l-5 6"],
};
const ic = (n, fill) => {
  const [d, f] = IC[n];
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="${f || fill ? "currentColor" : "none"}" stroke="${f ? "none" : "currentColor"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
};
$$("[data-ic]").forEach((e) => (e.innerHTML = ic(e.dataset.ic)));

/* ---------- state ---------- */
// two audio elements: the idle one preloads the next track so playback continues without a gap
const A = [new Audio(), new Audio()];
A.forEach((a) => {
  a.preload = "none";
  a.crossOrigin = "anonymous";
});
let au = A[0],
  ai = 0,
  pre = null,
  nextPick = null,
  queuedNext = null,
  unlocked = false;
const SILENT =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=";
const S = {
  vol: LS.get("vol", 1),
  shuf: LS.get("shuf", false),
  rep: LS.get("rep", false),
  crossfade: Math.min(15, Math.max(0, Number(LS.get("crossfade", 0)) || 0)),
  theme: LS.get("theme", CFG.theme),
  pref: "",
  viz: 0,
  sort: LS.get("sort", "new"),
  favOnly: false,
};
let legacyChannel = CFG.legacyChannel;
const channels = new Map(CFG.channels.map(({ id, title }) => [id, title]));
const channelInfo = new Map(CFG.channels.map((channel) => [channel.id, channel]));
const playlistFilters = new Map();
let playlists = new Map();
let account = null, playlistChannel = null, playlistTracks = null;
let deviceSync, remoteState = null;
const playbackPosition = () => remoteState ? deviceSync.position() : au.currentTime;
const playbackDuration = () => remoteState?.duration || au.duration;
let guestFollows = LS.get("follows", null);
let follows = new Map();
let followRevision = 0;
const channelSelections = new Map();
let favs = new Set(LS.get("favs", []));
let likeRevision = 0;
const likeWrites = new Set();
const blacklist = { track: new Map(), artist: new Map() };
let blacklistRevision = 0;
const blacklistText = (value) => {
  const text = value.replaceAll("\0", "").trim();
  return text.length <= 500 ? text : [...text].slice(0, 500).join("");
};
const artistKey = (artist) => blacklistText(artist.normalize("NFKC").toLowerCase().replace(/\s+/g, " "));
const isBlacklisted = (track) => blacklist.track.has(track.id) || blacklist.artist.has(track.artistKey);
const knownDurations = LS.get("durations", {});
const activeChannels = () => [...follows].filter(([id, selected]) => selected && channels.has(id)).map(([id]) => id);
// Do not re-sort a large playlist on every audio timeupdate during preloading.
let channelQueue;
function queuedChannelTracks() {
  const filters = playlistFilters.get(playlistChannel);
  if (channelQueue?.id !== playlistChannel || channelQueue.filters !== filters) {
    channelQueue = { id: playlistChannel, filters, tracks: filterTracks(channelTracks(playlistChannel), filters) };
  }
  return channelQueue.tracks;
}
const queueTracks = () => (
  playlistTracks ? playlistTracks.map(byId) :
    playlistChannel ? queuedChannelTracks() : V
).filter((track) => track && track.ready !== false && !isBlacklisted(track));
const trackKey = (t) => t.channel + ":" + t.id;
const mediaBase = CFG.accounts ? "/api/media" : "/api";
const mediaUrl = (kind, key) => {
  const [channel, id] = key.split(":");
  return `${mediaBase}/${kind}/${id}?channel=${encodeURIComponent(channel)}`;
};
const durationOf = (t) => t?.duration > 0 ? t.duration : knownDurations[t?.id] || 0;
const durationLabel = (duration) => Number.isFinite(duration) && duration > 0 ? fmt(duration) : "—";
let T = [],
  V = [],
  cur = null,
  currentTrack = null,
  hist = [],
  muted = false,
  E = 0;
const trackIndex = new Map();
const byId = (id) => trackIndex.get(id);
const playable = (id) => {
  const track = id == null ? null : byId(id);
  return track && !isBlacklisted(track) ? track : null;
};
const fmt = (s) => {
  s = Math.floor(Number.isFinite(s) && s > 0 ? s : 0);
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return (
    (h ? h + ":" + String(m).padStart(2, "0") : m) +
    ":" +
    String(s % 60).padStart(2, "0")
  );
};
let tt;
const toast = (m, duration = 1400) => {
  const t = $("#toast");
  t.querySelector("span").textContent = m;
  t.classList.add("show");
  clearTimeout(tt);
  tt = setTimeout(() => t.classList.remove("show"), duration);
};

/* ---------- theme switching ---------- */
let CA = "255,176,0",
  CB = "255,208,90";
function setTheme(n) {
  if (n !== "system" && !THEMES.includes(n)) n = CFG.theme === "system" || THEMES.includes(CFG.theme) ? CFG.theme : "system";
  S.pref = n;
  LS.set("theme", n);
  n = resolveTheme(n);
  S.theme = n;
  const modes = TH[n].viz;
  visualizerSelect.replaceChildren(...modes.map((mode) => new Option(
    mode === "ascii" ? "ASCII" : mode[0].toUpperCase() + mode.slice(1), mode,
  )));
  selectVisualizer(Math.max(0, modes.indexOf(LS.get("viz_" + n))));
  document.documentElement.dataset.theme = n;
  if (TH[n].artwork || TH[n].pixelArt) $("#idle-art").src = TH[n].artwork || pixelArt();
  if (currentTrack) {
    for (const img of $$("[data-fallback]")) img.src = fallbackArt(currentTrack);
  }
  const cs = getComputedStyle(document.documentElement);
  CA = cs.getPropertyValue("--a-rgb").trim();
  CB = cs.getPropertyValue("--b-rgb").trim();
  $$(".seg button").forEach((b) =>
    b.setAttribute("aria-pressed", b.dataset.th === S.pref),
  );
  document.querySelector("meta[name=theme-color]").content = cs
    .getPropertyValue("--bg")
    .trim();
  if (TH[n].city) resizeBg();
  else bx.clearRect(0, 0, bg.width, bg.height);
}
$$(".seg button").forEach((b) => (b.onclick = () => setTheme(b.dataset.th)));
systemDark.onchange = () => { if (S.pref === "system") setTheme("system"); };

/* ---------- covers ---------- */
const artCache = {};
function genArt(t) {
  if (artCache[t.id]) return artCache[t.id];
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d");
  let s = 0;
  for (const ch of t.id) s = (31 * s + ch.charCodeAt(0)) >>> 0;
  const h = s % 360;
  const g = x.createLinearGradient(0, 0, 256, 256);
  g.addColorStop(0, `hsl(${h} 33% 32%)`);
  g.addColorStop(1, `hsl(${(h + 30) % 360} 38% 13%)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  x.strokeStyle = "rgba(255,255,255,.12)";
  for (let radius = 72; radius <= 116; radius += 7) {
    x.beginPath();
    x.arc(128, 128, radius, 0, 2 * Math.PI);
    x.stroke();
  }
  x.font = "600 68px system-ui,sans-serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  const initial = (t.title.match(/[\p{L}\p{N}]/u) || ["#"])[0].toUpperCase();
  x.fillStyle = "#fff";
  x.fillText(initial, 128, 132);
  return (artCache[t.id] = c.toDataURL("image/jpeg", 0.8));
}
let sunset;
function pixelArt() {
  if (sunset) return sunset;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 40;
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#201713";
  paint.fillRect(0, 0, 40, 40);
  paint.fillStyle = "#332019";
  paint.fillRect(0, 13, 40, 27);
  paint.fillStyle = "#4a291c";
  paint.fillRect(0, 20, 40, 20);

  paint.fillStyle = "#ad7542";
  for (const [x, y] of [[5, 6], [14, 8], [31, 5], [35, 12], [9, 14]]) {
    paint.fillRect(x, y, 1, 1);
  }
  for (let y = 12; y <= 25; y++) {
    const radius = Math.floor(Math.sqrt(64 - (y - 19) ** 2));
    paint.fillStyle = y < 19 ? "#efb664" : y < 22 ? "#d88b45" : "#b96b34";
    paint.fillRect(20 - radius, y, radius * 2 + 1, 1);
  }

  for (let x = 0; x < 40; x++) {
    const ridge = Math.min(28 - Math.max(0, 8 - Math.abs(x - 5)),
      29 - Math.max(0, 8 - Math.abs(x - 34)));
    paint.fillStyle = "#693b27";
    paint.fillRect(x, ridge, 1, 40 - ridge);
    const foreground = 33 - Math.max(0, 5 - Math.abs(x - 30));
    paint.fillStyle = "#2c1f1b";
    paint.fillRect(x, foreground, 1, 40 - foreground);
  }
  return (sunset = canvas.toDataURL());
}

const fallbackArt = (t) => TH[S.theme].artwork || (TH[S.theme].pixelArt ? pixelArt() : genArt(t));
const coverUrl = (t) => `${mediaUrl("cover", t.id)}&v=${encodeURIComponent(t.cover_revision || "2")}`;
const coverSrc = (t) => t.cover ? coverUrl(t) : genArt(t);

/* ---------- audio graph ---------- */
let ctx, an, fd, td;
const gains = new Map();
const IOS =
  /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const AudioGraph = window.AudioContext || window.webkitAudioContext;
const canCrossfade = !IOS && !!AudioGraph;
function initAudio() {
  if (ctx || !canCrossfade) return;
  try {
    ctx = new AudioGraph();
    an = ctx.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.8;
    for (const a of A) {
      const gain = ctx.createGain();
      ctx.createMediaElementSource(a).connect(gain).connect(an);
      gains.set(a, gain.gain);
    }
    an.connect(ctx.destination);
    fd = new Uint8Array(an.frequencyBinCount);
    td = new Uint8Array(an.fftSize);
  } catch {
    ctx = null;
    an = null;
  }
}

/* ---------- playback ---------- */
// iOS only lets an element play if a user gesture already played it, so "unlock" the idle one once
function unlock() {
  if (unlocked) return;
  unlocked = true;
  if (offlineWorker) navigator.storage?.persist?.().catch(() => {});
  const o = A[1 - ai];
  o.src = SILENT;
  o.play()
    .then(() => o.pause())
    .catch(() => {});
}
function releaseAudio(audio) {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

function selectPlayingTrack(track, fromHist) {
  const { id } = track;
  playCounted = false;
  fadeFailed = false;
  if (!fromHist && cur !== null && cur !== id) hist.push(cur);
  cur = id;
  if (queuedNext === id) queuedNext = null;
  nextPick = null;
  if (!account && !usingSavedList) LS.set("last", id);
  $("#cu").textContent = "0:00";
  setRange($("#seek"), 0);
  deck(track);
}

let waitingForTrack;

function cancelTrackWait() {
  waitingForTrack?.controller.abort();
  waitingForTrack = null;
  $("#import-notice").hidden = true;
}

$("#cancel-track-wait").onclick = cancelTrackWait;

async function waitForTrack(track, fromHist, resume) {
  cancelTrackWait();
  const waiting = new AbortController();
  waitingForTrack = { id: track.id, controller: waiting };
  $("#import-message").textContent = `Preparing “${track.title}” for playback…`;
  $("#import-notice").hidden = false;
  const url = mediaUrl("availability", track.id);
  try {
    let method = "POST";
    const expires = Date.now() + 180000;
    while (Date.now() < expires && !waiting.signal.aborted) {
      const response = await fetch(url, {
        method, signal: waiting.signal, cache: "no-store",
        headers: method === "POST" ? { "X-TTV-Request": "1" } : { "X-Poll": "1" },
      });
      if (!response.ok) throw new Error();
      const { ready } = await response.json();
      if (waiting.signal.aborted || !byId(track.id)) return;
      if (ready) {
        byId(track.id).ready = true;
        play(track.id, fromHist, resume);
        void load(true);
        return;
      }
      method = "GET";
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
    if (!waiting.signal.aborted) toast("Import is still running. Tap the track to check again.", 4000);
  } catch {
    if (!waiting.signal.aborted) toast("Could not check the import. Tap the track to retry.", 4000);
  } finally {
    if (waitingForTrack?.controller === waiting) cancelTrackWait();
  }
}

function play(id, fromHist, resume = null) {
  const track = playable(id);
  if (!track) return;
  if (deviceSync?.select(id)) return;
  if (track.ready === false) {
    unlock();
    void waitForTrack(track, fromHist, resume);
    return;
  }
  cancelTrackWait();
  finishFade();
  stopListening(au);
  initAudio();
  unlock();
  if (ctx && ctx.state === "suspended") ctx.resume();
  const standby = A[1 - ai];
  if (pre?.ready && pre.id === id && standby.src && !standby.error) {
    const old = au;
    au = standby;
    ai = 1 - ai;
    releaseAudio(old);
    au.currentTime = 0;
  } else {
    au.src = mediaUrl("stream", id);
  }
  pre = null;
  selectPlayingTrack(track, fromHist);
  if (resume && !resume.playing) {
    au.preload = "metadata";
    au.load();
    au.currentTime = resume.position;
    deviceSync.publish();
    return;
  }
  if (resume) au.currentTime = resume.position;
  startPlayback();
}

function startPlayback() {
  const audio = au;
  audio.play().catch((error) => {
    if (error.name === "NotAllowedError" && audio === au && !deviceSync.remote()) {
      deviceSync.blocked();
    }
  });
}

let fade = null, fadeFailed = false;
function finishFade() {
  if (!fade) return;
  const standby = fade.outgoing === au ? fade.incoming : fade.outgoing;
  clearTimeout(fade.cleanup);
  fade = null;
  pre = null;
  releaseAudio(standby);
  for (const gain of gains.values()) {
    gain.cancelScheduledValues(ctx.currentTime);
    gain.setValueAtTime(1, ctx.currentTime);
  }
}

async function startCrossfade(outgoing) {
  if (!S.crossfade || !ctx || ctx.state !== "running" || fade || fadeFailed ||
      (S.rep && !queuedNext) || outgoing.paused || outgoing.seeking || outgoing.ended ||
      !Number.isFinite(outgoing.duration)) return;

  const remaining = () => (outgoing.duration - outgoing.currentTime) / outgoing.playbackRate;
  if (remaining() > S.crossfade || remaining() < .15) return;
  const id = pickNext();
  const incoming = A[1 - ai];
  if (!id || id === cur || pre?.id !== id || incoming.readyState < HTMLMediaElement.HAVE_FUTURE_DATA ||
      !Number.isFinite(incoming.duration)) return;

  const transition = fade = { outgoing, incoming, cleanup: 0 };
  const incomingGain = gains.get(incoming);
  incomingGain.setValueAtTime(0, ctx.currentTime);
  try {
    await incoming.play();
  } catch {
    if (fade === transition) {
      fadeFailed = true;
      finishFade();
    }
    return;
  }
  if (fade !== transition) return;
  const seconds = Math.min(S.crossfade, remaining(), incoming.duration / incoming.playbackRate / 2);
  if (seconds < .15 || outgoing.paused || pickNext() !== id) {
    finishFade();
    return;
  }

  stopListening(outgoing);
  au = incoming;
  ai = 1 - ai;
  pre = null;
  selectPlayingTrack(byId(id));
  startSample(incoming);
  $("#pp").classList.remove("buf");
  const now = ctx.currentTime;
  const outgoingGain = gains.get(outgoing);
  outgoingGain.setValueAtTime(1, now);
  outgoingGain.linearRampToValueAtTime(0, now + seconds);
  incomingGain.setValueAtTime(0, now);
  incomingGain.linearRampToValueAtTime(1, now + seconds);
  transition.cleanup = setTimeout(finishFade, seconds * 1000);
}
function deck(t) {
  const trackChanged = currentTrack?.id !== t.id;
  const creditsChanged = currentTrack?.title !== t.title || currentTrack?.artist !== t.artist;
  currentTrack = t;
  if (fullPlayer.open) syncScreenLock();
  const artist = t.artist || "Unknown artist";
  document.body.classList.add("has-track");
  $("#ttl").textContent = $("#dock-title").textContent = t.title;
  $("#art").textContent = $("#dock-artist").textContent = artist;
  for (const img of [$("#cover"), $("#dock-cover")]) {
    img.onerror = () => {
      img.onerror = null;
      img.dataset.fallback = "";
      img.src = fallbackArt(t);
    };
    img.toggleAttribute("data-fallback", !t.cover);
    img.src = t.cover ? coverSrc(t) : fallbackArt(t);
    img.hidden = false;
  }
  $("#du").textContent = durationLabel(au.duration > 0 && Number.isFinite(au.duration) ? au.duration : durationOf(t));
  $("#src").innerHTML = channelLink(t.channel, false);
  $("#np-download").href = mediaUrl("download", t.id);
  $("#np-download").hidden = t.ready === false;
  updateNowFollow();
  markExplore?.();
  document.title = t.title + " · " + CFG.name;
  if (trackChanged && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (const element of [$(".now-details"), $(".dock-meta")]) {
      element.getAnimations().forEach((animation) => animation.cancel());
      element.animate([{ opacity: 0.45, translate: "0 4px" }, { opacity: 1, translate: "0 0" }],
        { duration: 180, easing: "ease-out" });
    }
  }
  const previous = $("#list .cur");
  if (previous) {
    previous.classList.remove("cur");
    const previousTrack = byId(previous.dataset.id);
    if (previousTrack) previous.querySelector(".track-play").ariaLabel = trackActionLabel(previousTrack);
  }
  const li = $(`#list [data-id="${t.id}"]`);
  if (li) {
    li.classList.add("cur");
    li.querySelector(".track-play").ariaLabel = trackActionLabel(t);
  }
  renderNext();
  favUI();
  if (trackChanged || creditsChanged) refreshLyrics();
  if ("mediaSession" in navigator)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist,
      album: channels.get(t.channel) || t.channel,
      artwork: [{ src: coverSrc(t), sizes: "256x256" }],
    });
}

function renderNext() {
  const next = remoteState ? playable(remoteState.next) :
    queuedNext || (cur !== null && !S.rep) ? byId(pickNext()) : null;
  $("#up-next").hidden = !next || (next.id === cur && queuedNext !== next.id);
  $("#nxt").innerHTML = !$("#up-next").hidden
    ? `<div class="next-track">${thumbnail(next)}<div>
        <strong dir="auto">${esc(next.title)}</strong><small dir="auto">${esc(next.artist || "Unknown artist")}</small>
      </div><span class="track-time">${durationLabel(durationOf(next))}</span></div>`
    : "";
}

function nextId(d) {
  const queue = queueTracks();
  if (!queue.length) return null;
  const i = queue.findIndex((t) => t.id === cur);
  if (i < 0) return queue[0].id;
  return queue[(i + d + queue.length) % queue.length].id;
}
function step(d) {
  if (deviceSync?.control(d > 0 ? "next" : "previous")) return;
  if (d > 0) return play(pickNext());
  const queue = queueTracks();
  if (!queue.length) return;
  if (d < 0) {
    if (au.currentTime > 3) {
      au.currentTime = 0;
      return;
    }
    while (hist.length) {
      const previous = playable(hist.pop());
      if (previous && (playlistChannel ? queue.includes(previous) : playlistTracks || usingSavedList || follows.get(previous.channel))) return play(previous.id, true);
    }
  }
  play(nextId(d));
}
function pickNext() {
  if (playable(queuedNext)) return queuedNext;
  queuedNext = null;
  // the next track is decided early so it can be preloaded (and shown as "Up next")
  const queue = queueTracks();
  if (nextPick !== null && nextPick !== cur && queue.some((t) => t.id === nextPick))
    return nextPick;
  nextPick = null;
  if (!queue.length) return null;
  if (S.shuf && queue.length > 1) {
    let id;
    do {
      id = queue[Math.floor(Math.random() * queue.length)].id;
    } while (id === cur);
    nextPick = id;
  } else nextPick = nextId(1);
  return nextPick;
}
async function preload() {
  if (deviceSync?.remote()) return;
  if (fade || (S.rep && !queuedNext) || (navigator.onLine && navigator.connection?.saveData)) return;
  const id = pickNext();
  if (!id || id === cur || byId(id)?.ready === false || pre?.id === id) return;
  const standby = A[1 - ai];
  releaseAudio(standby);
  const pending = pre = { id, ready: false };
  // Persist the whole file first so the standby element reuses it, including
  // on browsers that only buffer a few seconds with preload="auto".
  if (navigator.onLine && !usingSavedList && navigator.serviceWorker?.controller) {
    const [channel, messageId] = id.split(":");
    await offlineCacheMessage(navigator.serviceWorker.controller, "preload", { channel, id: messageId }).catch(() => {});
  }
  if (pre !== pending || fade || standby === au) return;
  standby.preload = "auto";
  standby.src = mediaUrl("stream", id);
  standby.load();
  pending.ready = true;
}
function discardQueuedTracks(excluded) {
  const excludes = (id) => {
    if (id == null) return false;
    const track = byId(id);
    return !track || excluded(track);
  };
  if (excludes(queuedNext)) queuedNext = null;
  if (excludes(waitingForTrack?.id)) cancelTrackWait();
  if (excludes(pre?.id)) {
    if (fade) finishFade();
    else {
      releaseAudio(A[1 - ai]);
      pre = null;
    }
  }
}
function useLibraryQueue() {
  playlistChannel = playlistTracks = null;
  discardQueuedTracks((track) => !usingSavedList && !follows.get(track.channel));
}
function toggle() {
  if (deviceSync?.control(remoteState?.playing ? "pause" : "play")) return;
  if (!au.src || au.error) {
    if (playable(cur)) play(cur);
    else if (playable(queuedNext)) play(queuedNext);
    else if (V.length) play(V[0].id);
    return;
  }
  if (au.paused) {
    initAudio();
    if (ctx) ctx.resume();
    startPlayback();
  } else au.pause();
}

/* ---------- list ---------- */
function thumbnail(t, playable = false) {
  const image = t.cover ? `<img loading="lazy" decoding="async" src="${coverUrl(t)}" alt="">` : "";
  return `<span class="th" aria-hidden="true">${ic("note")}${image}${playable ? `<span class="tile-play">${ic("play")}</span>` : ""}</span>`;
}

const isActiveTrack = (id) => cur === id && (remoteState?.track === id || (!!au.getAttribute("src") && !au.error));
const trackActionLabel = (t) => (
  isActiveTrack(t.id) ? "Open player for " : t.ready === false ? "Prepare and play " : "Play "
) + t.title;
const trackTitle = (track) => `<span class="track-label"><span dir="auto">${esc(track.title)}</span>${track.ready === false
  ? '<small>Audio pending</small>' : ""}</span>`;

function channelTracks(id) {
  if (playlists.has(id)) return playlists.get(id).tracks.filter(track => !isBlacklisted(track));
  return T.filter((track) => track.channel === id && !isBlacklisted(track));
}

// Library and channel queues must use the same ordering as their visible rows.
function filterTracks(tracks, { query = "", favOnly = false, sort = "new" } = {}) {
  const q = query.trim().toLowerCase();
  const sorting = {
    new: (a, b) => b.date.localeCompare(a.date),
    old: (a, b) => a.date.localeCompare(b.date),
    az: (a, b) => a.title.localeCompare(b.title),
    long: (a, b) => durationOf(b) - durationOf(a),
  };
  return tracks.filter((t) => (!favOnly || favs.has(t.id)) &&
    (!q || `${t.title} ${t.artist} ${channelName(t.channel)} ${channelIdentity(channelInfo.get(t.channel) || { id: t.channel })}`.toLowerCase().includes(q))
  ).sort(sorting[sort] || sorting.new);
}

const skeletonArt = '<span class="th skeleton-fill"></span>';
const skeletonCopy = '<span class="skeleton-copy"><i class="skeleton-fill"></i><i class="skeleton-fill"></i></span>';
function trackSkeletons(count) {
  return `<li class="track-skeleton" aria-hidden="true">${skeletonArt}${skeletonCopy}<i class="skeleton-time skeleton-fill"></i></li>`.repeat(count);
}

const trackBatchSize = 48;
const trackBatchObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting && !target.hidden && document.activeElement !== target) target.onclick?.();
  }
}, { rootMargin: "160px 0px" }) : null;

function showTrackBatches(list, more, tracks, visible = trackBatchSize, withSource = true) {
  list.innerHTML = tracks.slice(0, visible).map((track) => trackRow(track, withSource)).join("");
  function updateMore() {
    more.hidden = visible >= tracks.length;
    trackBatchObserver?.unobserve(more);
    if (!more.hidden) trackBatchObserver?.observe(more);
  }
  more.onclick = (event) => {
    const batch = tracks.slice(visible, visible + trackBatchSize);
    const previous = list.lastElementChild;
    list.insertAdjacentHTML("beforeend", batch.map((track) => trackRow(track, withSource)).join(""));
    visible += batch.length;
    updateMore();
    if (event) previous?.nextElementSibling?.querySelector(".track-play")?.focus();
  };
  updateMore();
}

function catalogPending() {
  return lastTrackList === undefined && !loadError;
}

let libraryRowsDirty = true;
let resetLibraryRows = false;
function renderLibraryRows() {
  if (!libraryRowsDirty) return;
  const list = $("#list");
  const more = $("#library-tracks-more");
  if ($("#page-library").hidden) {
    if (!V.length && list.childElementCount) showTrackBatches(list, more, V);
    return;
  }
  const pending = catalogPending();
  const visible = resetLibraryRows ? trackBatchSize : Math.max(trackBatchSize, list.children.length);
  $("#library-track-panel").hidden = !pending && !V.length;
  list.setAttribute("aria-busy", String(pending));
  showTrackBatches(list, more, V, visible);
  if (pending) list.innerHTML = trackSkeletons(6);
  libraryRowsDirty = resetLibraryRows = false;
}

function render() {
  channelQueue = null;
  const enabled = new Set(activeChannels());
  const available = T.filter((t) => (usingSavedList || enabled.has(t.channel)) && !isBlacklisted(t));
  V = filterTracks(available, { query: $("#q").value, favOnly: S.favOnly, sort: S.sort });
  nextPick = null;
  libraryRowsDirty = true;
  renderLibraryRows();
  const unavailable = [...enabled].filter((id) => missingChannels.includes(id));
  const hasFollows = !$("#library-channels").hidden;
  $("#st").textContent = [
    loadError || (lastTrackList === undefined ? "Loading tracks…" :
      usingSavedList && !available.length ? "No music saved yet. Play a track online to save it here." :
      V.length ? (available.length === V.length ? "" : `${V.length} of ${available.length} tracks`) :
      available.length ? "No tracks match." : enabled.size ? "No tracks in the selected channels." :
        hasFollows ? "Select channels to add tracks to your library." : "Follow a channel to add tracks to your library."),
    unavailable.length ? `Unavailable: ${unavailable.map((id) => "@" + id).join(", ")}` : "",
  ].filter(Boolean).join(" ");
  $("#st").classList.toggle("loading-status", catalogPending());
  $("#stats").textContent = usingSavedList ? `Offline · ${available.length} saved ${available.length === 1 ? "track" : "tracks"}` : lastTrackList === undefined
    ? (loadError ? "Library unavailable" : "Loading library…")
    : `${available.length} ${available.length === 1 ? "track" : "tracks"} · ${enabled.size} ${enabled.size === 1 ? "channel" : "channels"}`;
  $("#retry").hidden = !loadError && !unavailable.length;
  $("#library-explore").hidden = usingSavedList || hasFollows || Boolean(loadError) || lastTrackList === undefined;
  renderNext();
  updateNowFollow();
  renderHome();
}
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement && e.target.matches(".th img")) e.target.hidden = true;
}, true);
function renderLibraryFilter() {
  resetLibraryRows = true;
  render();
}
$("#q").oninput = renderLibraryFilter;
$("#sort").value = S.sort;
$("#sort").onchange = (e) => {
  S.sort = e.target.value;
  LS.set("sort", S.sort);
  renderLibraryFilter();
};
$("#favf").onclick = (e) => {
  S.favOnly = !S.favOnly;
  e.currentTarget.setAttribute("aria-pressed", S.favOnly);
  renderLibraryFilter();
};

const likeContent = (track, liked) => ic("heart", liked) + (CFG.accounts
  ? `<span aria-hidden="true">${(track?.like_count || 0).toLocaleString(undefined, { notation: "compact" })}</span>` : "");
const likeLabel = (track, liked) => `${liked ? "Unlike" : "Like"}${CFG.accounts
  ? ` · ${(track?.like_count || 0).toLocaleString()} ${track?.like_count === 1 ? "like" : "likes"}` : ""}`;

function updateLikeButton(button, track, liked) {
  button.setAttribute("aria-label", likeLabel(track, liked));
  button.setAttribute("aria-pressed", liked);
  button.innerHTML = likeContent(track, liked);
}

async function toggleFav(id) {
  if (offlineListener) return toast("Connect to update your account likes.");
  if (likeWrites.has(id)) return;
  const liked = !favs.has(id);
  const listener = account?.id;
  if (listener) {
    likeWrites.add(id);
    const [channel, track] = id.split(":");
    try {
      const { like_count: count } = await communityApi(`/likes/${channel}/${track}`, liked ? "PUT" : "DELETE");
      if (account?.id !== listener) return;
      const entry = byId(id);
      if (entry) entry.like_count = count;
    } catch (error) {
      showFormError(error.message);
      return;
    } finally {
      likeWrites.delete(id);
    }
  }
  liked ? favs.add(id) : favs.delete(id);
  likeRevision++;
  if (account) saveOfflineCatalog(navigator.serviceWorker?.controller);
  if (!account) LS.set("favs", [...favs]);
  for (const button of $$(`li[data-id="${id}"] [data-feed-fav]`)) {
    updateLikeButton(button, byId(id), liked);
  }
  if (S.favOnly) render();
  const track = byId(id);
  if (track) {
    if (playlistFilters.get(playlistChannel)?.favOnly) {
      channelQueue = null;
      nextPick = null;
      renderNext();
    }
    const visibleId = $("#explore-list")?.dataset.playlist;
    if (!$("#page-explore").hidden && playlistFilters.get(visibleId)?.favOnly) renderExplore();
  }
  favUI();
  toast(liked ? "Liked" : "Like removed");
}
function favUI() {
  const on = cur !== null && favs.has(cur);
  $("#fav").disabled = cur === null;
  $("#fav").setAttribute("aria-label", likeLabel(currentTrack, on));
  $("#fav").setAttribute("aria-pressed", on);
  $("#fav").innerHTML = `<span>${ic("heart", on)}</span>`;
}

/* ---------- controls ---------- */
$("#pp").onclick = toggle;
$("#prev").onclick = () => step(-1);
$("#next").onclick = () => step(1);
function setToggle(id, key) {
  const b = $(id);
  b.setAttribute("aria-pressed", S[key]);
  LS.set(key, S[key]);
}
$("#shuf").onclick = () => {
  if (deviceSync?.control("shuffle")) return;
  S.shuf = !S.shuf;
  nextPick = null;
  setToggle("#shuf", "shuf");
  toast("Shuffle " + (S.shuf ? "on" : "off"));
  renderNext();
  deviceSync.publish();
};
$("#rep").onclick = () => {
  if (deviceSync?.control("repeat")) return;
  S.rep = !S.rep;
  setToggle("#rep", "rep");
  toast("Repeat " + (S.rep ? "on" : "off"));
  renderNext();
  deviceSync.publish();
};
$("#fav").onclick = () => {
  if (cur !== null) toggleFav(cur);
};
const visualizerSelect = $("#visualizer-mode");
function selectVisualizer(index, save = false) {
  S.viz = index;
  const mode = TH[S.theme].viz[index];
  fullPlayer.dataset.visualizer = mode;
  visualizerSelect.value = mode;
  if (save) LS.set("viz_" + S.theme, mode);
  $("#vizb").setAttribute("aria-pressed", mode !== "off");
  $("#vizb").setAttribute("aria-label", `Change visualizer (current: ${mode})`);
}
visualizerSelect.onchange = () => selectVisualizer(visualizerSelect.selectedIndex, true);
$("#vizb").onclick = () => {
  selectVisualizer((S.viz + 1) % TH[S.theme].viz.length, true);
  toast("Visualizer: " + visualizerSelect.selectedOptions[0].text);
};
function showVolume(volume, silent) {
  setRange($("#vol"), volume);
  $("#mute").innerHTML = ic(volume === 0 || silent ? "mute" : "vol");
}
function setVol(v) {
  S.vol = Math.max(0, Math.min(1, v));
  A.forEach((a) => (a.volume = S.vol));
  showVolume(S.vol, muted);
  LS.set("vol", S.vol);
  deviceSync?.publish();
}
function changeVolume(value) {
  if (deviceSync?.adjust("volume", value)) return;
  muted = false;
  A.forEach((a) => (a.muted = false));
  setVol(value);
}
$("#vol").oninput = (e) => changeVolume(+e.target.value);
$("#mute").onclick = () => {
  if (deviceSync?.control("mute")) return;
  muted = !muted;
  A.forEach((a) => (a.muted = muted));
  showVolume(S.vol, muted);
  deviceSync.publish();
};
function setRange(input, value) {
  input.value = value;
  input.style.setProperty("--fill", (input.valueAsNumber / Number(input.max)) * 100 + "%");
}
let drag = false;
$("#seek").addEventListener("pointerdown", () => (drag = true));
for (const event of ["pointerup", "pointercancel"]) {
  window.addEventListener(event, () => (drag = false));
}
function seekTo(seconds) {
  const duration = playbackDuration();
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(seconds)) return;
  const position = Math.min(duration, Math.max(0, seconds));
  setRange($("#seek"), position / duration * 1000);
  $("#cu").textContent = fmt(position);
  if (!deviceSync?.adjust("seek", position / duration)) au.currentTime = position;
}
$("#seek").oninput = (e) => seekTo(playbackDuration() * e.target.value / 1000);

let lastPos = 0;
A.forEach((a) => {
  const g =
    (f) =>
    (...x) => {
      if (a === au && !deviceSync?.remote()) f(...x);
    }; // only the active element drives the UI
  a.onplay = g(() => {
    updateSharedNext();
    document.body.classList.add("playing");
    $("#pp").innerHTML = ic("pause");
    $("#pp").setAttribute("aria-label", "Pause");
  });
  a.onpause = g(() => {
    if (!a.paused) return;
    finishFade();
    stopListening(a);
    if (!account) shareBus?.postMessage({ type: "paused", tab: tabId });
    updateSharedNext();
    document.body.classList.remove("playing");
    $("#pp").innerHTML = ic("play");
    $("#pp").setAttribute("aria-label", "Play");
  });
  a.onwaiting = g(() => {
    stopListening(a);
    $("#pp").classList.add("buf");
  });
  a.oncanplay = g(() => $("#pp").classList.remove("buf"));
  a.onplaying = g(() => {
    startSample(a);
    a.oncanplay();
  });
  a.onseeking = g(() => {
    finishFade();
    sample = null;
  });
  a.onseeked = g(() => {
    if (!a.paused && a.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) startSample(a);
  });
  const updateDuration = g(() => {
    const t = byId(cur);
    if (!t) return;
    if (!account && Number.isFinite(a.duration) && a.duration > 0 && !t.duration && knownDurations[t.id] !== a.duration) {
      knownDurations[t.id] = a.duration;
      LS.set("durations", knownDurations);
      const time = $(`[data-id="${t.id}"] .track-time`);
      if (time) time.textContent = durationLabel(a.duration);
    }
    $("#du").textContent = durationLabel(
      Number.isFinite(a.duration) && a.duration > 0 ? a.duration : durationOf(t),
    );
    refreshLyrics();
  });
  a.onloadedmetadata = a.ondurationchange = updateDuration;
  a.onerror = g(() => {
    finishFade();
    const rowAction = $("#list .cur .track-play");
    if (rowAction && currentTrack) rowAction.ariaLabel = trackActionLabel(currentTrack);
    $("#pp").classList.remove("buf");
    toast(navigator.onLine ? "Could not load this track" : "This track is unavailable offline");
  });
  a.onended = g(() => {
    if (refreshSleepTimer()) return;
    stopListening(a);
    if (S.rep && !queuedNext) {
      playCounted = false;
      a.currentTime = 0;
      a.play().catch(() => {});
    } else if (!waitingForTrack) step(1);
  });
  a.ontimeupdate = g(() => {
    updateLyricLine(a.currentTime);
    if (refreshSleepTimer()) return;
    recordListening(a);
    if (!drag) {
      const v = Number.isFinite(a.duration) && a.duration > 0 ? (a.currentTime / a.duration) * 1000 : 0;
      setRange($("#seek"), v);
    }
    $("#cu").textContent = fmt(a.currentTime);
    if (!a.paused && (playCounted || queuedNext || (canCrossfade && S.crossfade))) void preload();
    startCrossfade(a);
    if (
      "mediaSession" in navigator &&
      isFinite(a.duration) &&
      Date.now() - lastPos > 1500
    ) {
      lastPos = Date.now();
      try {
        navigator.mediaSession.setPositionState({
          duration: a.duration,
          position: a.currentTime,
          playbackRate: 1,
        });
      } catch {}
    }
  });
});
if ("mediaSession" in navigator) {
  const m = navigator.mediaSession,
    h = (a, f) => {
      try {
        m.setActionHandler(a, f);
      } catch {}
    };
  h("play", () => { if (!deviceSync?.control("play") && au.paused) toggle(); });
  h("pause", () => { if (!deviceSync?.control("pause")) au.pause(); });
  h("previoustrack", () => step(-1));
  h("nexttrack", () => step(1));
  h("seekto", (d) => seekTo(d.seekTime));
  h("seekbackward", () => seekTo(playbackPosition() - 10));
  h("seekforward", () => seekTo(playbackPosition() + 10));
}

/* ---------- playback settings ---------- */
const crossfadeInput = $("#crossfade");
crossfadeInput.disabled = !canCrossfade;
$("#crossfade-note").hidden = canCrossfade;
function showCrossfadeValue() {
  setRange(crossfadeInput, S.crossfade);
  $("#crossfade-value").textContent = S.crossfade ? S.crossfade + " s" : "Off";
  crossfadeInput.setAttribute("aria-valuetext", S.crossfade ? S.crossfade + " seconds" : "Off");
}
showCrossfadeValue();
crossfadeInput.oninput = () => {
  S.crossfade = Number(crossfadeInput.value);
  LS.set("crossfade", S.crossfade);
  if (!S.crossfade) finishFade();
  showCrossfadeValue();
};

let sleepDeadline = 0, sleepInterval = 0;
function clearSleepTimer(message) {
  clearInterval(sleepInterval);
  sleepDeadline = 0;
  $("#sleep-remaining").hidden = true;
  $("#sleep-cancel").hidden = true;
  $("#sleep-start").textContent = "Start";
  $("#sleep-start").setAttribute("aria-label", "Start timer");
  $("#sleep-status").textContent = message;
}
function refreshSleepTimer() {
  if (!sleepDeadline) return false;
  const seconds = Math.ceil((sleepDeadline - Date.now()) / 1000);
  if (seconds > 0) {
    $("#sleep-remaining").textContent = fmt(seconds) + " remaining";
    return false;
  }
  finishFade();
  if (!deviceSync?.control("pause")) au.pause();
  clearSleepTimer("Playback paused by the sleep timer.");
  return true;
}
$("#sleep-start").onclick = () => {
  clearInterval(sleepInterval);
  sleepDeadline = Date.now() + Number($("#sleep-length").value) * 60_000;
  $("#sleep-remaining").hidden = false;
  $("#sleep-cancel").hidden = false;
  $("#sleep-start").textContent = "Restart";
  $("#sleep-start").setAttribute("aria-label", "Restart timer");
  $("#sleep-status").textContent = "Playback will pause when the timer ends.";
  refreshSleepTimer();
  sleepInterval = setInterval(refreshSleepTimer, 1000);
  $("#sleep-cancel").scrollIntoView({ block: "nearest" });
};
$("#sleep-cancel").onclick = () => {
  clearSleepTimer("Sleep timer cancelled.");
  $("#sleep-start").focus();
};
document.addEventListener("visibilitychange", refreshSleepTimer);

/* ---------- full-screen player ---------- */
const fullPlayer = $("#full-player");
const nowPanel = $(".now-panel");
// Move one live panel so queue, menus, lyrics and playback stay in sync.
const compactPanel = matchMedia("(max-width: 993px)");
function placeNowPanel() {
  const explore = visibleRoute === "explore" || visibleRoute === "explore/~channels";
  pageMain.classList.toggle("browse-with-player", explore);
  if (fullPlayer.open) return;
  if (compactPanel.matches && (explore || visibleRoute === "library")) {
    const links = $(explore ? "#page-explore .home-links" : "#page-library .home-links");
    if (links.nextElementSibling !== nowPanel) links.after(nowPanel);
  } else {
    const parent = explore ? pageMain : $("#page-library");
    if (nowPanel.parentElement !== parent) parent.append(nowPanel);
  }
}
compactPanel.addEventListener("change", placeNowPanel);
const playerDock = $("#deck");
new ResizeObserver(() => {
  if (!fullPlayer.open && playerDock.offsetHeight) {
    document.documentElement.style.setProperty("--measured-dock", playerDock.offsetHeight + "px");
  }
}).observe(playerDock);
const dockExpand = $("#dock-expand");
const playerMotionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const fullPlayerClip = "inset(0% 0% 0% 0% round 0px)";
let fullPlayerOpener, playerOrigin, playerAnimation = null, playerClosing = false;
const lyricsButton = $("#lyrics-button");
const focusButton = $("#focus-button");
const lyricsToggle = $("#lyrics-toggle");
const focusToggle = $("#focus-toggle");
const lyricsPanel = $("#lyrics-panel");
const lyricsStatus = $("#lyrics-status");
const lyricsLoading = $("#lyrics-loading");
const lyricsList = $("#lyrics-lines");
const lyricsText = $("#lyrics-text");
let allLyrics = false, lyricsKey = null, lyricsRequest = null, lyricCues = [], activeLyric = -2;
const playerFont = $("#player-font");
playerFont.value = LS.get("playerFont", "serif");
if (!playerFont.value) playerFont.value = "serif";
fullPlayer.dataset.font = playerFont.dataset.font = playerFont.value;
playerFont.onchange = () => {
  fullPlayer.dataset.font = playerFont.dataset.font = playerFont.value;
  LS.set("playerFont", playerFont.value);
};
const transitionSelect = $("#lyric-transition");
transitionSelect.value = LS.get("lyricTransition", "slide");
if (!transitionSelect.value) transitionSelect.value = "slide";
transitionSelect.onchange = () => {
  LS.set("lyricTransition", transitionSelect.value);
  previewLyrics();
};
const wordLyricTransitions = new Set(["typewriter", "karaoke"]);
const lyricWordSegmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;
let controlsTimer, ownsFullscreen = false;

function appendLyricWords(row, text) {
  const parts = lyricWordSegmenter
    ? Array.from(lyricWordSegmenter.segment(text), ({ segment }) => segment)
    : text.match(/\s+|\S+/g);
  for (const part of parts) {
    if (!part.trim()) {
      row.append(part);
    } else if (/^\p{P}+$/u.test(part) && row.lastChild instanceof HTMLSpanElement) {
      row.lastChild.append(part);
    } else {
      const word = document.createElement("span");
      word.textContent = part;
      word.style.setProperty("--lyric-word", row.childElementCount);
      row.append(word);
    }
  }
}

const lyricSample = $("#lyric-sample");
const lyricSampleText = lyricSample.textContent;
const replayPreview = $("#preview-replay");
function previewLyrics() {
  const transition = transitionSelect.value;
  lyricSample.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
  lyricSample.textContent = lyricSampleText;
  replayPreview.hidden = playerMotionPreference.matches || transition === "none";
  if (replayPreview.hidden) return;
  if (!wordLyricTransitions.has(transition)) {
    const start = {
      slide: { transform: "translateY(1em)", opacity: 0 },
      fade: { opacity: .25 },
      pop: { transform: "translateY(.12em) scale(.86)", opacity: .35 },
    };
    return lyricSample.animate([start[transition], { transform: "none", opacity: 1 }],
      { duration: 300, easing: "ease-out" });
  }
  lyricSample.replaceChildren();
  appendLyricWords(lyricSample, lyricSampleText);
  const typing = transition === "typewriter";
  const duration = typing ? 100 : 600;
  [...lyricSample.children].forEach((word, i) => {
    const frames = typing ? [{ opacity: 0 }, { opacity: 1 }] : [{ color: "var(--tx)" }, { color: "var(--a)" }];
    word.animate(frames, { delay: i * duration, duration: typing ? 1 : duration, fill: "backwards" });
  });
}
replayPreview.onclick = previewLyrics;
playerMotionPreference.addEventListener("change", previewLyrics);
replayPreview.hidden = playerMotionPreference.matches || transitionSelect.value === "none";

function renderLyricWindow(index, transition = "none") {
  const previous = lyricCues.findLastIndex((cue, position) => position < index && cue.row);
  const next = lyricCues.findIndex((cue, position) => position > index && cue.row);
  const rows = [previous, index, next].map((position) => lyricCues[position]?.row).filter(Boolean);
  const oldPositions = transition === "slide" ? new Map([...lyricsList.children].filter((row) => !row.hidden)
    .map((row) => [row, row.getBoundingClientRect().top])) : null;
  for (const row of lyricsList.children) {
    row.getAnimations().forEach((animation) => animation.cancel());
    row.hidden = !allLyrics && !rows.includes(row);
  }
  if (transition === "pop") {
    lyricCues[index]?.row?.animate(
      [{ transform: "translateY(.12em) scale(.86)", opacity: .35 }, { transform: "none", opacity: 1 }],
      { duration: 300, easing: "cubic-bezier(.2,.8,.25,1)" },
    );
  } else if (transition === "fade") {
    for (const row of rows) row.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }
  if (!oldPositions) return;
  for (const row of rows) {
    const top = row.getBoundingClientRect().top;
    const shift = oldPositions.has(row) ? oldPositions.get(row) - top : row.offsetHeight * Math.sign(index - activeLyric);
    row.animate([{ transform: `translateY(${shift}px)`, opacity: oldPositions.has(row) ? 1 : 0 },
      { transform: "translateY(0)", opacity: 1 }], { duration: 300, easing: "cubic-bezier(.2,.7,.25,1)" });
  }
}

function updateLyricLine(time) {
  if (lyricsPanel.hidden || !lyricCues.length) return;
  const transition = lyricsList.dataset.transition;
  const start = lyricCues[activeLyric]?.time ?? -Infinity;
  const end = lyricCues[activeLyric + 1]?.time ?? Infinity;
  if (activeLyric === -2 || time < start || time >= end) {
    const index = lyricCues.findLastIndex((cue) => cue.time <= time);
    lyricCues[activeLyric]?.row?.removeAttribute("aria-current");
    lyricCues[index]?.row?.setAttribute("aria-current", "true");
    const animate = activeLyric !== -2 && !playerMotionPreference.matches;
    if (!allLyrics) renderLyricWindow(index, animate ? transition : "none");
    activeLyric = index;
  }
  if (allLyrics || !wordLyricTransitions.has(transition) || playerMotionPreference.matches) return;
  const cue = lyricCues[activeLyric];
  const words = cue?.row?.childElementCount;
  if (!words) return;
  const typewriter = transition === "typewriter";
  const limit = typewriter ? Math.min(words * .1, .7) : words * .9;
  // Only line timestamps are available, so spread words across the cue and cap long gaps.
  const interval = (lyricCues[activeLyric + 1]?.time ?? playbackDuration()) - cue.time;
  const duration = interval > 0 ? Math.min(interval, limit) : limit;
  const steps = (time - cue.time) * words / duration;
  const progress = String(Math.min(words, typewriter ? Math.floor(steps) + 1 : steps));
  if (cue.row.style.getPropertyValue("--lyric-progress") !== progress) {
    cue.row.style.setProperty("--lyric-progress", progress);
  }
}

function toggleAllLyrics() {
  if (!lyricCues.length) return;
  allLyrics = !allLyrics;
  lyricsList.classList.toggle("all-lyrics", allLyrics);
  renderLyricWindow(activeLyric);
  const row = lyricCues[activeLyric]?.row;
  lyricsList.scrollTop = allLyrics && row ? row.offsetTop - lyricsList.clientHeight / 3 : 0;
}

lyricsList.ondblclick = toggleAllLyrics;

async function refreshLyrics() {
  lyricsButton.disabled = focusButton.disabled = !currentTrack;
  lyricsButton.setAttribute("aria-pressed", lyricsToggle.checked);
  $("#player-share").disabled = !currentTrack;
  for (const button of $$(".current-menu")) button.disabled = !currentTrack;
  const visible = Boolean(currentTrack && lyricsToggle.checked && fullPlayer.open);
  fullPlayer.classList.toggle("show-lyrics", visible);
  lyricsPanel.hidden = !visible;
  const duration = currentTrack?.duration > 0 ? 0 :
    (Number.isFinite(playbackDuration()) ? playbackDuration().toFixed(2) : 0);
  const credits = currentTrack?.credits_revision ? "&v=" + encodeURIComponent(currentTrack.credits_revision) : "";
  const key = visible ? mediaUrl("lyrics", currentTrack.id) + credits + (duration ? `&duration=${duration}` : "") : null;
  if (key === lyricsKey) return;
  lyricsRequest?.abort();
  lyricsKey = key;
  lyricCues = [];
  activeLyric = -2;
  allLyrics = false;
  lyricsList.classList.remove("all-lyrics");
  lyricsList.replaceChildren();
  lyricsList.hidden = lyricsText.hidden = true;
  lyricsLoading.hidden = !visible;
  lyricsStatus.classList.toggle("loading-status", visible);
  if (!visible) return;
  lyricsList.scrollTop = lyricsText.scrollTop = 0;
  lyricsStatus.textContent = "Finding lyrics…";
  const controller = lyricsRequest = new AbortController();
  try {
    const response = await fetch(key, { signal: controller.signal });
    if (!response.ok) throw new Error("Lyrics request failed");
    const result = await response.json();
    if (controller.signal.aborted) return;
    if (result.status === "synced") {
      const transition = transitionSelect.value;
      lyricsList.dataset.transition = transition;
      const animateWords = wordLyricTransitions.has(transition);
      lyricCues = result.lines.map(({ time, text }) => {
        const row = text ? document.createElement("li") : null;
        if (row) {
          row.dir = "auto";
          if (animateWords) appendLyricWords(row, text);
          else row.textContent = text;
          lyricsList.append(row);
        }
        return { time, row };
      });
      lyricsStatus.textContent = "";
      lyricsList.hidden = false;
      updateLyricLine(playbackPosition());
    } else if (result.status === "plain") {
      lyricsStatus.textContent = "Lyrics · no timing available";
      lyricsText.textContent = result.text;
      lyricsText.hidden = false;
    } else {
      lyricsStatus.textContent = result.status === "instrumental" ? "Instrumental track" : "No matching lyrics found";
    }
  } catch {
    if (!controller.signal.aborted) lyricsStatus.textContent = "Could not load lyrics. Toggle Lyrics to retry.";
  } finally {
    if (lyricsRequest === controller && !controller.signal.aborted) {
      lyricsLoading.hidden = true;
      lyricsStatus.classList.remove("loading-status");
    }
  }
}

lyricsButton.onclick = () => {
  lyricsToggle.checked = !lyricsToggle.checked;
  refreshLyrics();
};
focusButton.onclick = () => {
  focusToggle.checked = !focusToggle.checked;
  focusToggle.onchange();
};
lyricsToggle.onchange = refreshLyrics;

// A screen lock belongs to the visible player, including the dialog on iOS
// where native fullscreen may be unavailable. A lock can be revoked by the OS.
let screenLock, requestingLock = false;
function needsScreen() {
  return fullPlayer.open && !playerClosing && !document.hidden && Boolean(currentTrack);
}
async function syncScreenLock() {
  if (!needsScreen()) {
    const previous = screenLock;
    screenLock = null;
    await previous?.release().catch(() => {});
    return;
  }
  if (!navigator.wakeLock || requestingLock || (screenLock && !screenLock.released)) return;
  requestingLock = true;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (needsScreen()) screenLock = lock;
    else await lock.release();
  } catch {
    // Low-power mode and browser policy may deny the request.
  } finally {
    requestingLock = false;
  }
}
document.addEventListener("visibilitychange", syncScreenLock);
addEventListener("pageshow", syncScreenLock);

let interacting = false;
function hideFocusControls() {
  clearTimeout(controlsTimer);
  if (!fullPlayer.open || interacting) return;
  fullPlayer.classList.remove("controls-visible");
  if (document.activeElement?.closest("#full-player .dialog-head, #full-player #deck")) {
    fullPlayer.focus({ preventScroll: true });
  }
}

function revealFocusControls() {
  if (!fullPlayer.open) return;
  fullPlayer.classList.add("controls-visible");
  clearTimeout(controlsTimer);
  if (!interacting && currentTrack) controlsTimer = setTimeout(hideFocusControls, 4000);
}

function leaveFocus() {
  focusToggle.checked = false;
  focusButton.setAttribute("aria-pressed", "false");
  fullPlayer.classList.remove("focus-mode");
  revealFocusControls();
  if (ownsFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  ownsFullscreen = false;
}

focusToggle.onchange = async () => {
  if (!focusToggle.checked) return leaveFocus();
  focusButton.setAttribute("aria-pressed", "true");
  fullPlayer.classList.add("focus-mode");
  syncScreenLock();
  revealFocusControls();
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    try {
      await document.documentElement.requestFullscreen();
      ownsFullscreen = document.fullscreenElement === document.documentElement;
      if (!focusToggle.checked) leaveFocus();
    } catch {}
  }
};
document.addEventListener("fullscreenchange", () => {
  if (ownsFullscreen && !document.fullscreenElement) leaveFocus();
});
fullPlayer.addEventListener("pointerdown", event => {
  interacting = true;
  clearTimeout(controlsTimer);
  if (event.pointerType === "mouse") revealFocusControls();
});
for (const type of ["pointerup", "pointercancel"]) {
  window.addEventListener(type, () => {
    if (!interacting) return;
    interacting = false;
    revealFocusControls();
  });
}
fullPlayer.addEventListener("pointermove", event => {
  if (event.pointerType === "mouse") revealFocusControls();
});
fullPlayer.addEventListener("click", () => {
  revealFocusControls();
  syncScreenLock();
});
fullPlayer.addEventListener("input", revealFocusControls);
fullPlayer.addEventListener("keydown", revealFocusControls);
$("#player-share").onclick = () => openShare(currentTrack);
$("#share-dialog").addEventListener("close", revealFocusControls);

function playerClipFrom(opener) {
  const { top, right, bottom, left } = opener.getBoundingClientRect();
  const inset = (distance, size) => Math.min(100, Math.max(0, distance * 100 / size)) + "%";
  return `inset(${inset(top, innerHeight)} ${inset(innerWidth - right, innerWidth)}
    ${inset(innerHeight - bottom, innerHeight)} ${inset(left, innerWidth)} round 12px)`;
}

function openFullPlayer(opener) {
  if (fullPlayer.open) return;
  fullPlayerOpener = opener;
  playerOrigin = playerClipFrom(playerDock.contains(opener) ? playerDock : opener);
  $(".full-player-content").append(nowPanel, playerDock, $("#import-notice"), $("#toast"));
  fullPlayer.showModal();
  revealFocusControls();
  syncScreenLock();
  refreshLyrics();
  fullPlayer.scrollTop = 0;
  if (!playerMotionPreference.matches) {
    playerAnimation = fullPlayer.animate(
      { clipPath: [playerOrigin, fullPlayerClip] },
      { duration: 280, easing: "cubic-bezier(.2, .75, .3, 1)" },
    );
  }
}

function minimizeFullPlayer(event) {
  event?.preventDefault();
  if (playerClosing) return;
  if (playerMotionPreference.matches) {
    fullPlayer.close();
    return;
  }
  playerClosing = true;
  const clip = getComputedStyle(fullPlayer).clipPath;
  playerAnimation?.cancel();
  playerAnimation = fullPlayer.animate(
    { clipPath: [clip === "none" ? fullPlayerClip : clip, playerOrigin] },
    { duration: 210, easing: "ease-in", fill: "forwards" },
  );
  playerAnimation.onfinish = () => fullPlayer.close();
}

fullPlayer.addEventListener("cancel", (event) => {
  if (!focusToggle.checked) return minimizeFullPlayer(event);
  event.preventDefault();
  leaveFocus();
  revealFocusControls();
});
fullPlayer.querySelector("form").addEventListener("submit", minimizeFullPlayer);

fullPlayer.addEventListener("close", () => {
  if (fullPlayer.open) return;
  clearTimeout(controlsTimer);
  interacting = false;
  syncScreenLock();
  leaveFocus();
  refreshLyrics();
  playerAnimation?.cancel();
  playerAnimation = null;
  playerClosing = false;
  placeNowPanel();
  fullPlayer.before(playerDock);
  document.body.append($("#import-notice"), $("#toast"));
  const opener = fullPlayerOpener.getClientRects().length ? fullPlayerOpener : dockExpand;
  opener.focus({ preventScroll: true });
});

dockExpand.onclick = () => openFullPlayer(dockExpand);
$("#art-expand").onclick = (event) => openFullPlayer(event.currentTarget);
$("#ttl").onclick = () => openFullPlayer($("#art-expand"));
playerDock.onclick = (event) => {
  if (!event.target.closest("button, a, input")) openFullPlayer(dockExpand);
};

let playerSwipe, suppressSwipeClick = false;
document.addEventListener("pointerdown", (event) => {
  playerSwipe = null;
  suppressSwipeClick = false;
  if (event.pointerType !== "touch" || !event.isPrimary || playerClosing) return;
  const { target } = event;
  const control = target.closest("button, a, input, select");
  if (control && control !== dockExpand) return;
  const surface = target.closest("body > #deck .dock-track, #full-player .player-bar, #full-player .stage");
  if (!surface) return;
  playerSwipe = {
    x: event.clientX, y: event.clientY, id: event.pointerId,
    full: fullPlayer.open, canSkip: !surface.classList.contains("player-bar"),
  };
}, true);
document.addEventListener("pointercancel", (event) => {
  if (playerSwipe?.id === event.pointerId) playerSwipe = null;
});
document.addEventListener("pointerup", (event) => {
  if (playerSwipe?.id !== event.pointerId) return;
  const { x, y, full, canSkip } = playerSwipe;
  playerSwipe = null;
  if (full !== fullPlayer.open || playerClosing) return;
  const dx = event.clientX - x, dy = event.clientY - y;
  const horizontal = Math.abs(dx), vertical = Math.abs(dy);
  suppressSwipeClick = Math.max(horizontal, vertical) > 12;
  if (vertical >= 48 && vertical > horizontal * 1.25) {
    if (full && dy > 0) minimizeFullPlayer();
    if (!full && dy < 0) openFullPlayer(dockExpand);
  } else if (canSkip && currentTrack && horizontal >= 48 && horizontal > vertical * 1.25) {
    step(dx < 0 ? 1 : -1);
  }
}, true);
document.addEventListener("click", (event) => {
  if (!suppressSwipeClick || event.detail === 0) return;
  suppressSwipeClick = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

/* ---------- help + keys ---------- */
function help(on) {
  const dialog = $("#help");
  if (on && !dialog.open && $("#helpb").getClientRects().length) dialog.showModal();
  else if (!on && dialog.open) dialog.close();
}
$("#helpb").onclick = () => help(true);
$("#help").onclick = (e) => {
  if (e.target.id === "help") help(false);
};
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || $("dialog[open]:not(#full-player)")) return;
  if (e.target.matches("input,select")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  const k = e.key.toLowerCase();
  if (e.key === "Escape") return help(false);
  if (e.code === "Space" && !e.target.matches("button,a")) {
    e.preventDefault();
    toggle();
  } else if (k === "n") step(1);
  else if (k === "p") step(-1);
  else if (e.key === "ArrowRight" && !e.target.matches("input")) {
    seekTo(playbackPosition() + 10);
  } else if (e.key === "ArrowLeft" && !e.target.matches("input")) {
    seekTo(playbackPosition() - 10);
  } else if (e.key === "ArrowUp" && !e.target.matches("input")) {
    e.preventDefault();
    changeVolume((remoteState?.volume ?? S.vol) + 0.05);
  } else if (e.key === "ArrowDown" && !e.target.matches("input")) {
    e.preventDefault();
    changeVolume((remoteState?.volume ?? S.vol) - 0.05);
  } else if (k === "m") $("#mute").click();
  else if (k === "s") $("#shuf").click();
  else if (k === "r") $("#rep").click();
  else if (k === "f") $("#fav").click();
  else if (k === "v") $("#vizb").click();
  else if (k === "t") {
    const order = ["system", ...THEMES];
    setTheme(order[(order.indexOf(S.pref) + 1) % order.length]);
    toast("Theme: " + S.pref);
  } else if (e.key === "/") {
    if (fullPlayer.open) return;
    e.preventDefault();
    if ($("#page-library").hidden) {
      addEventListener("hashchange", () => $("#q").focus(), { once: true });
      location.hash = "library";
    } else $("#q").focus();
  } else if (e.key === "?") help(true);
});

/* ---------- signal source (real analyser or simulated) ---------- */
const SF = new Uint8Array(512),
  ST = new Uint8Array(1024);
let amp = 0;
function signal(t) {
  if (an) {
    an.getByteFrequencyData(fd);
    an.getByteTimeDomainData(td);
    let b = 0;
    for (let i = 1; i < 8; i++) b += fd[i];
    return { f: fd, w: td, bass: b / 7 / 255 };
  }
  amp += ((au.paused ? 0.05 : 1) - amp) * 0.05;
  const beat = Math.pow(Math.max(0, Math.sin(t * 0.0085)), 6);
  for (let i = 0; i < 512; i++) {
    const x = i / 512;
    let v =
      (0.5 + 0.5 * Math.sin(t * 0.003 + i * 0.35)) *
      (0.25 + 0.75 * Math.pow(1 - x, 1.6));
    v *= 0.5 + 0.5 * beat * (1.2 - x);
    SF[i] = Math.min(255, v * 255 * amp);
  }
  for (let i = 0; i < 1024; i++)
    ST[i] =
      128 +
      Math.sin(i * 0.07 + t * 0.01) * 40 * amp * (1 + beat) +
      Math.sin(i * 0.19 - t * 0.02) * 18 * amp;
  let b = 0;
  for (let i = 1; i < 8; i++) b += SF[i];
  return { f: SF, w: ST, bass: b / 7 / 255 };
}

/* ---------- cyberpunk city background ---------- */
const bg = $("#bg"),
  bx = bg.getContext("2d");
let BW = 1,
  BH = 1,
  K = 1,
  H,
  city = [],
  wins = [],
  drops = [],
  off = 0;
function mkDrop(init) {
  return {
    x: Math.random() * BW,
    y: init ? Math.random() * BH : -20,
    l: (10 + Math.random() * 26) * K,
    s: (9 + Math.random() * 12) * K,
  };
}
function resizeBg() {
  if (!TH[S.theme].city) return;
  K = Math.min(devicePixelRatio || 1, 1.5);
  BW = bg.width = (innerWidth * K) | 0;
  BH = bg.height = (innerHeight * K) | 0;
  H = BH * 0.6;
  city = [];
  wins = [];
  let x = -20 * K;
  while (x < BW) {
    const w = (34 + Math.random() * 80) * K,
      h = (50 + Math.random() * Math.min(230, innerHeight * 0.32)) * K;
    city.push({ x, w, h });
    const step = 9 * K;
    for (let wx = x + 6 * K; wx < x + w - 8 * K; wx += step)
      for (let wy = H - h + 10 * K; wy < H - 8 * K; wy += step * 1.5)
        if (Math.random() < 0.2)
          wins.push({
            x: wx,
            y: wy,
            on: Math.random() < 0.7,
            c: Math.random() < 0.5 ? 0 : 1,
            s: 3 * K,
          });
    x += w + Math.random() * 10 * K;
  }
  drops = Array.from({ length: Math.min(150, (innerWidth / 7) | 0) }, () =>
    mkDrop(true),
  );
  if (REDUCED) drawBg(0, 0.1);
}
function drawBg(t, e) {
  const c = bx;
  c.clearRect(0, 0, BW, BH);
  const g = c.createRadialGradient(BW / 2, H, 0, BW / 2, H, BW * 0.6);
  g.addColorStop(0, `rgba(${CA},${0.28 + e * 0.4})`);
  g.addColorStop(1, `rgba(${CA},0)`);
  c.fillStyle = g;
  c.fillRect(0, 0, BW, BH);
  for (const b of city) {
    c.fillStyle = "#09061a";
    c.fillRect(b.x, H - b.h, b.w, b.h);
    c.fillStyle = `rgba(${CB},.55)`;
    c.fillRect(b.x, H - b.h, b.w, 1.5 * K);
  }
  for (const w of wins) {
    if (!REDUCED && Math.random() < 0.0007) w.on = !w.on;
    if (!w.on) continue;
    c.fillStyle = w.c ? `rgba(${CB},.75)` : `rgba(${CA},.8)`;
    c.fillRect(w.x, w.y, w.s, w.s * 1.4);
  }
  const fg = c.createLinearGradient(0, H, 0, BH);
  fg.addColorStop(0, "#0a0618");
  fg.addColorStop(1, `rgba(${CA},.16)`);
  c.fillStyle = fg;
  c.fillRect(0, H, BW, BH - H);
  c.lineWidth = K;
  c.strokeStyle = `rgba(${CB},.28)`;
  c.beginPath();
  for (let i = -24; i <= 24; i++) {
    c.moveTo(BW / 2 + i * 7 * K, H);
    c.lineTo(BW / 2 + i * BW * 0.075, BH);
  }
  c.stroke();
  if (!REDUCED) off = (off + 0.002 + e * 0.014) % 1;
  for (let k = 0; k < 14; k++) {
    const p = (k + off) / 14;
    const y = H + (BH - H) * p * p;
    c.strokeStyle = `rgba(${CA},${0.12 + p * 0.55})`;
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(BW, y);
    c.stroke();
  }
  if (!REDUCED) {
    c.strokeStyle = `rgba(${CB},.22)`;
    c.lineWidth = K;
    c.beginPath();
    for (const d of drops) {
      c.moveTo(d.x, d.y);
      c.lineTo(d.x - d.l * 0.14, d.y + d.l);
      d.y += d.s * (1 + e * 1.6);
      d.x -= d.s * 0.1;
      if (d.y > BH || d.x < 0) Object.assign(d, mkDrop(false));
    }
    c.stroke();
  }
}

/* ---------- visualizers ---------- */
const vz = $("#viz"),
  vc = vz.getContext("2d");
let VW = 0,
  VK = 1;
function resizeViz() {
  const r = vz.getBoundingClientRect();
  VK = Math.min(devicePixelRatio || 1, 1.5, 1600 / Math.max(1, r.width, r.height));
  VW = vz.width = (r.width * VK) | 0;
  vz.height = (r.height * VK) | 0;
}
new ResizeObserver(resizeViz).observe(vz);
function wave(d, yc, amp, glow, two) {
  const c = vc,
    wv = d.w,
    n = wv.length,
    w = VW;
  for (let p = 0; p < (two ? 2 : 1); p++) {
    c.strokeStyle = `rgb(${p ? CB : CA})`;
    c.globalAlpha = p ? 0.6 : 1;
    c.lineWidth = (glow ? 2.2 : 1.5) * VK;
    c.shadowBlur = glow ? 12 * VK : 0;
    c.shadowColor = c.strokeStyle;
    c.beginPath();
    for (let i = 0; i < n; i += 4) {
      const x = (i / n) * w,
        y = yc + ((wv[i] - 128) / 128) * amp + (p ? 3 * VK : 0);
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
  c.shadowBlur = 0;
}
function drawViz(d, t) {
  const w = VW,
    h = vz.height,
    c = vc;
  c.clearRect(0, 0, w, h);
  const mode = TH[S.theme].viz[S.viz];
  const f = d.f,
    cx = w / 2,
    cy = h / 2,
    band = TH[S.theme].band;
  c.lineCap = "round";
  if (mode === "ring") {
    const N = 84,
      r0 = Math.min(w, h) * 0.405,
      half = N / 2;
    c.lineWidth = w * 0.0085;
    c.shadowBlur = 10 * VK;
    for (let side = 0; side < 2; side++) {
      c.strokeStyle = `rgb(${side ? CB : CA})`;
      c.shadowColor = `rgb(${side ? CB : CA})`;
      c.beginPath();
      for (let i = side ? half : 0; i < (side ? N : half); i++) {
        const j = i < half ? i : N - 1 - i,
          bin = 2 + Math.floor(Math.pow(j / half, 1.5) * 200),
          v = f[bin] / 255;
        const a = (i / N) * Math.PI * 2 - Math.PI / 2,
          len = (0.008 + v * 0.075) * Math.min(w, h);
        c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        c.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      }
      c.stroke();
    }
    c.shadowBlur = 0;
    c.lineWidth = VK * 1.5;
    c.strokeStyle = `rgba(${CB},${0.35 + E * 0.5})`;
    c.beginPath();
    c.arc(cx, cy, r0 * (0.94 - E * 0.04), 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([3 * VK, 12 * VK]);
    c.lineDashOffset = -t * 0.02;
    c.strokeStyle = `rgba(${CA},.7)`;
    c.beginPath();
    c.arc(cx, cy, r0 * 0.84, 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
  } else if (mode === "bars" && !band) {
    const N = Math.max(10, Math.min(56, Math.round(w / (6 * VK)))),
      bw = w / N;
    const g = c.createLinearGradient(0, h, 0, h * 0.45);
    g.addColorStop(0, `rgb(${CA})`);
    g.addColorStop(1, `rgb(${CB})`);
    c.fillStyle = g;
    c.shadowBlur = 8 * VK;
    c.shadowColor = `rgb(${CB})`;
    for (let i = 0; i < N; i++) {
      const v = f[2 + Math.floor(Math.pow(i / N, 1.6) * 220)] / 255,
        bh = Math.max(VK, v * h * 0.36);
      c.fillRect(i * bw + bw * 0.15, h - bh, bw * 0.7, bh);
    }
    c.shadowBlur = 0;
  } else if (mode === "bars") {
    // Rounded bars along the lower edge of the player.
    const top = h * band,
      mh = h - top - 2 * VK,
      N = Math.max(8, Math.min(34, Math.round(w / (5 * VK)))),
      bw = w / N;
    c.fillStyle = `rgb(${CA})`;
    c.beginPath();
    for (let i = 0; i < N; i++) {
      const v = f[2 + Math.floor(Math.pow(i / N, 1.6) * 200)] / 255,
        bh = Math.max(VK, v * mh),
        x = i * bw + bw * 0.2;
      c.roundRect && S.theme !== "minecraft"
        ? c.roundRect(x, h - bh - 2 * VK, bw * 0.6, bh, bw * 0.3)
        : c.rect(x, h - bh - 2 * VK, bw * 0.6, bh);
    }
    c.fill();
  } else if (mode === "ascii") {
    // terminal: block characters
    const fs = Math.max(4 * VK, Math.min(12 * VK, Math.round(w / 34)));
    c.font = `${fs}px ${MONO}`;
    c.textBaseline = "alphabetic";
    const cw = c.measureText("█").width || fs * 0.6,
      cols = Math.floor(w / cw),
      rows = Math.floor((h * (1 - band)) / fs),
      ch = ["█", "▓", "▒", "░"];
    for (let i = 0; i < cols; i++) {
      const v = f[2 + Math.floor(Math.pow(i / cols, 1.5) * 200)] / 255,
        lv = Math.round(v * rows);
      for (let r = 0; r < lv; r++) {
        const p = r / rows;
        c.fillStyle = `rgba(${CA},${0.95 - p * 0.55})`;
        c.fillText(
          ch[Math.min(3, Math.floor(p * 4))],
          i * cw,
          h - r * fs - 2 * VK,
        );
      }
    }
  } else if (mode === "scope") {
    wave(d, h * (band + (1 - band) / 2), h * (1 - band) * 0.42, false, false);
  } else if (mode === "wave") {
    wave(d, h * 0.78, h * 0.18, true, true);
  } else if (mode === "calm") {
    for (let i = 0; i < 3; i++) {
      c.strokeStyle = `rgba(${CA},${0.24 - i * 0.06})`;
      c.lineWidth = VK * (1.6 - i * 0.35);
      c.beginPath();
      c.arc(
        cx,
        cy,
        Math.min(w, h) * (0.37 + i * 0.041 + E * 0.016 + Math.sin(t * 0.0007 + i) * 0.004),
        0,
        7,
      );
      c.stroke();
    }
  }
}

const vizBlob = $("#viz-blob");
let blobLevel = 0;
function drawBlob(signal) {
  // RMS follows the music, with a faster attack and a softer release.
  let power = 0;
  for (const sample of signal.w) power += ((sample - 128) / 128) ** 2;
  const rms = Math.sqrt(power / signal.w.length);
  // The Web Audio graph already receives the element volume. The existing
  // fallback signal (including iOS) needs the volume applied explicitly.
  const level = au.paused || muted || !S.vol ? 0 : Math.min(1, rms * 4) * (an ? 1 : S.vol);
  blobLevel += (level - blobLevel) * (level > blobLevel ? .23 : .065);
  vizBlob.style.transform = `scale(${(.68 + blobLevel * 1.08).toFixed(3)})`;
}

let animateDock;
if (!navigator.connection?.saveData) {
  import("./glass.js?v=" + appVersion).then(module => { animateDock = module.animateDock; })
    .catch(() => { /* The CSS surface also works offline. */ });
}

/* ---------- main loop ---------- */
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  if (!lyricsList.hidden && !allLyrics && wordLyricTransitions.has(lyricsList.dataset.transition)) {
    updateLyricLine(playbackPosition());
  }
  const theme = TH[S.theme];
  const mode = theme.viz[S.viz];
  const showViz = fullPlayer.open && mode !== "off" && !playerMotionPreference.matches;
  if (!au.paused && (!fullPlayer.open || fullPlayer.classList.contains("controls-visible"))) animateDock?.(t, an, fd);
  if (!showViz && !theme.city) return;
  const d = signal(t);
  E += (d.bass - E) * 0.25;
  if (theme.city && !playerMotionPreference.matches) drawBg(t, E);
  if (!showViz) return;
  if (mode === "blob") drawBlob(d);
  else if (VW && vz.height) drawViz(d, t);
}

/* ---------- offline storage ---------- */
const cacheLimit = $("#cache-limit");
const cacheStatus = $("#cache-status");
let savedCacheLimit = cacheLimit.value, catalogCleared = false;
const clearCache = $("#clear-cache");
const clearCacheStatus = $("#clear-cache-status");
function offlineCacheMessage(worker, type, options = {}) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error()); }, 10000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      channel.port1.close();
      data.ok ? resolve(data) : reject(new Error());
    };
    worker.postMessage({ type, managed: CFG.accounts, ...options }, [channel.port2]);
  });
}

let cacheUsageRequest;
async function refreshCacheUsage() {
  if ($("#page-settings").hidden || $('[data-settings-panel="storage"]').hidden || document.hidden) return;
  const request = {};
  cacheUsageRequest = request;
  const display = $("#cache-usage");
  try {
    const worker = await offlineWorker;
    if (!worker) throw new Error();
    const { bytes } = await offlineCacheMessage(worker, "cache-usage");
    if (cacheUsageRequest !== request) return;
    const sizes = [[1e9, "GB"], [1e6, "MB"], [1e3, "KB"], [1, "B"]];
    const [unit, label] = sizes.find(([unit]) => bytes >= unit) || sizes.at(-1);
    display.textContent = `${(bytes / unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${label} cached on this device`;
  } catch {
    if (cacheUsageRequest === request) display.textContent = "Could not measure the cache in this browser.";
  }
}
setInterval(refreshCacheUsage, 30000);

clearCache.onclick = async () => {
  clearCache.disabled = true;
  clearCacheStatus.hidden = false;
  clearCacheStatus.textContent = "Clearing saved files…";
  loadVersion++;
  loading = false;
  try {
    const worker = await offlineWorker;
    if (worker) await offlineCacheMessage(worker, "clear-cache");
    await window.caches?.delete("tw-library");
    if (usingSavedList) await load(false, true);
    else catalogCleared = true;
    clearCacheStatus.textContent = "Cache cleared.";
  } catch {
    clearCacheStatus.textContent = "Could not clear the cache. Try again after reloading.";
  } finally {
    clearCache.disabled = false;
    void refreshCacheUsage();
  }
};

function requestCacheLimit(limit) {
  const worker = navigator.serviceWorker?.controller;
  if (worker && new URL(worker.scriptURL).searchParams.get("v") === appVersion) {
    cacheLimit.disabled = true;
    worker.postMessage({ type: "cache-limit", limit });
  }
}

navigator.serviceWorker?.addEventListener("message", ({ data }) => {
  if (data?.type !== "cache-limit") return;
  if (data.limit !== undefined) {
    if (usingSavedList && String(data.limit) !== savedCacheLimit) void load(false, true);
    savedCacheLimit = String(data.limit);
    void refreshCacheUsage();
  }
  cacheLimit.value = savedCacheLimit;
  cacheLimit.disabled = data.failed && !data.setting;
  cacheStatus.hidden = !data.failed;
  cacheStatus.textContent = data.setting ? "Could not save the cache limit. Try again." : "Offline storage is unavailable.";
});
navigator.serviceWorker?.addEventListener("controllerchange", () => {
  requestCacheLimit();
  saveOfflineCatalog(navigator.serviceWorker.controller);
});
if (offlineWorker) offlineWorker.then(() => requestCacheLimit());
else {
  cacheStatus.hidden = false;
  cacheStatus.textContent = "Offline storage is unavailable.";
}
cacheLimit.onchange = () => requestCacheLimit(Number(cacheLimit.value));

/* ---------- channels and data ---------- */
let catalogTag, catalogParts, lastTrackList, loadError = "", missingChannels = [], loading = false, usingSavedList = false;
let loadVersion = 0, offlineListener = null;
function channelLink(id, icon) {
  if (channelInfo.get(id)?.invite_only) return `<a href="#explore/${id}">${esc(channelName(id))}</a>`;
  return `<a href="https://t.me/${encodeURIComponent(id)}" target="_blank" rel="noopener">${icon ? ic("telegram") : ""}@${esc(id)}</a>`;
}

function showChannelOptions() {
  const available = [...follows.keys()].filter((id) => channels.has(id));
  const option = (id) => `<input type="checkbox" value="${esc(id)}"><span dir="auto">${esc(channelName(id))}</span>`;
  $("#channel-options").innerHTML = available.map((id) => `<div class="channel-option">
    <label>${option(id)}</label><a class="chip" href="#explore/${id}" aria-label="Open ${esc(channelName(id))}">Open</a></div>`).join("");
  $("#library-channel-options").innerHTML = available.map((id) => `<label class="check-option">${option(id)}</label>`).join("");
  $("#library-channels").hidden = usingSavedList || !available.length;
  $("#channel-note").textContent = available.length ? "" : "Follow a channel to add it to your playlist.";
  syncChannelOptions();
}

function syncChannelOptions() {
  for (const input of $$("#channel-options input, #library-channel-options input")) {
    const pending = channelSelections.get(input.value);
    input.checked = pending?.checked ?? follows.get(input.value);
    input.disabled = Boolean(pending);
  }
  const total = $("#library-channel-options").children.length;
  $("#library-channel-toggle").textContent = `Channels ${activeChannels().length}/${total}`;
}

const channelIdentity = (item) => item.invite_only ? "Private Telegram channel" : "@" + item.id;
const channelName = (id) => channels.get(id) || channelIdentity(channelInfo.get(id) || { id });
function updateChannelLinks() {
  $("#channel-rail").innerHTML = [...follows.keys()].filter((id) => channels.has(id)).map((id) =>
    `<li><a href="#explore/${id}">${ic("telegram")}<span>${esc(channelName(id))}</span></a></li>`).join("");
  $(".channel-rail").hidden = !$("#channel-rail").childElementCount;
  const archived = [...channelInfo.values()].filter((channel) => channel.archive);
  $("#archive-empty").hidden = !!archived.length;
  $("#archive-links").innerHTML = archived.map(({ id }) =>
    `<li><a class="btn" href="${mediaBase}/download-all?channel=${encodeURIComponent(id)}" download><span>${ic("dl")}</span>${esc(channelInfo.get(id)?.invite_only ? channelName(id) : "@" + id)} ZIP</a></li>`
  ).join("");
}

$("#library-channel-options").onchange = $("#channel-options").onchange = async ({ target }) => {
  const { value, checked } = target;
  const listener = account?.id;
  const focused = target === document.activeElement;
  const selection = { checked };
  channelSelections.set(value, selection);
  syncChannelOptions();
  try {
    if (listener) await communityApi(`/follows/${value}`, "PATCH", { selected: checked });
    if (channelSelections.get(value) !== selection || !follows.has(value)) return;
    follows.set(value, checked);
    followRevision++;
    if (!listener) saveGuestFollows();
    finishFade();
    if (currentTrack && !follows.get(currentTrack.channel)) clearPlayer();
    useLibraryQueue();
    render();
  } catch (error) {
    if (channelSelections.get(value) === selection) toast(error.message);
  } finally {
    if (channelSelections.get(value) === selection) {
      channelSelections.delete(value);
      syncChannelOptions();
      if (focused && document.activeElement === document.body) target.focus({ preventScroll: true });
    }
  }
};

function saveOfflineCatalog(worker) {
  if (!worker || usingSavedList || !lastTrackList || clearCache.disabled || missingChannels.length) return;
  const payload = JSON.parse(lastTrackList);
  if (CFG.accounts && payload.listener !== (account?.id ?? null)) return;
  catalogCleared = false;
  worker.postMessage({ type: "save-catalog", catalog: {
    managed: CFG.accounts, listener: account?.id ?? null,
    tracks: CFG.accounts ? payload.tracks : payload,
    channels: [...channelInfo.values()],
    favorites: account ? [...favs] : [], blacklist: account ? blacklistEntries() : [],
  } });
}

async function load(poll = false, force = false) {
  if (loading && !force) return;
  loading = true;
  const version = ++loadVersion;
  const followVersion = followRevision;
  if (!poll && loadError && lastTrackList === undefined) {
    loadError = "";
    render();
    renderExplore();
  }
  try {
    const url = CFG.accounts ? "/api/catalog" : "/api/tracks";
    let response;
    if (navigator.onLine) {
      try {
        const headers = poll ? { "X-Poll": "1" } : {};
        if (poll && CFG.accounts && lastTrackList && !usingSavedList && !loadError && !force) {
          if (catalogTag) headers["If-None-Match"] = catalogTag;
          if (catalogParts) headers["X-Catalog-Parts"] = catalogParts;
        }
        response = await fetch(url, {
          headers,
          signal: AbortSignal.timeout?.(10000),
        });
      } catch { /* The offline index also works when the network is unreachable. */ }
    }
    if (response?.status === 304) return;
    if (response && !response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.error === "busy"
        ? "The server is at its hourly listener limit. Try again later."
        : problem.detail || "Could not load tracks.");
    }
    const fromCache = !response;
    const missing = (response?.headers.get("X-Unavailable-Channels") || "").split(",").filter(Boolean);
    let data;
    if (fromCache) {
      const worker = navigator.serviceWorker?.controller || await offlineWorker;
      if (!worker) throw new Error("Offline storage is unavailable in this browser.");
      const { library } = await offlineCacheMessage(worker, "offline-library");
      if (account && library.listener !== account.id) {
        library.tracks = [];
        library.channels = [];
      }
      data = JSON.stringify(CFG.accounts ? library : library.tracks);
    } else {
      data = await response.text();
    }
    if (version !== loadVersion) return;
    const changed = data !== lastTrackList || missing.join(",") !== missingChannels.join(",") ||
      fromCache !== usingSavedList || loadError;
    if (changed) {
      const payload = JSON.parse(data);
      const items = CFG.accounts ? payload.tracks : payload;
      if (!Array.isArray(items)) throw new Error("Could not load tracks.");
      if (!fromCache && CFG.accounts && payload.listener !== (account?.id ?? null)) {
        await refreshAccount();
        if (version !== loadVersion) return;
        if (payload.listener !== (account?.id ?? null)) throw new Error("The listener changed. Try loading tracks again.");
      }
      if (CFG.accounts && !fromCache) {
        if (payload.unchanged?.length) {
          const retained = new Set(payload.unchanged);
          const previous = JSON.parse(lastTrackList);
          for (const track of previous.tracks) {
            if (retained.has(track.channel)) items.push(track);
          }
          const order = new Map(payload.channels.map((channel, index) => [channel.id, index]));
          items.sort((a, b) => (a.date === b.date ? order.get(a.channel) - order.get(b.channel)
            : a.date < b.date ? 1 : -1));
          payload.unchanged = [];
          data = JSON.stringify(payload);
        }
        catalogTag = response.headers.get("ETag");
        catalogParts = Object.values(payload.parts || {}).slice(0, 100).join(",");
      }
      usingSavedList = fromCache;
      offlineListener = fromCache ? payload.listener ?? null : null;
      if (fromCache && guestAccountDialog.open) guestAccountDialog.close();
      if (CFG.accounts) {
        channels.clear();
        channelInfo.clear();
        for (const channel of payload.channels) {
          channels.set(channel.id, channel.title);
          channelInfo.set(channel.id, channel);
        }
        if (!fromCache && account && followVersion === followRevision) {
          follows = new Map(payload.follows.map(({ channel_id, selected }) => [channel_id, selected]));
        }
      }
      for (const t of items) {
        if (!channels.has(t.channel)) {
          channels.set(t.channel, "");
          channelInfo.set(t.channel, { id: t.channel, title: "", archive: false });
        }
      }
      if (!legacyChannel && channels.size === 1) legacyChannel = channels.keys().next().value;
      if (!account && legacyChannel && [...favs].some((id) => typeof id === "number")) {
        for (const id of favs) {
          if (typeof id !== "number") continue;
          favs.delete(id);
          favs.add(legacyChannel + ":" + id);
        }
        LS.set("favs", [...favs]);
      }
      T = items.map((t) => ({ ...t, id: trackKey(t), artistKey: artistKey(t.artist) }));
      trackIndex.clear();
      for (const track of T) trackIndex.set(track.id, track);
      playlists = publicPlaylists(T, channelInfo, CFG.accounts);
      lastTrackList = data;
      missingChannels = missing;
      loadError = "";
      if (!fromCache && !account) applyGuestFollows();
      if (!fromCache) {
        offlineWorker?.then(worker => {
          if (version === loadVersion) saveOfflineCatalog(worker);
        });
      } else if (offlineListener && !account) {
        favs = new Set(payload.favorites);
        loadBlacklist(payload.blacklist || []);
      }
      if (fromCache) {
        cancelTrackWait();
        if (playlistChannel && !channels.has(playlistChannel) && !playlists.has(playlistChannel)) playlistChannel = null;
      }
      updateProfileFollowers();
      if (cur !== null && !playable(cur) && !(fromCache && !au.paused)) clearPlayer();
      else discardQueuedTracks(isBlacklisted);
      const updated = byId(cur);
      if (updated && (updated.title !== currentTrack?.title || updated.artist !== currentTrack?.artist ||
          updated.cover_revision !== currentTrack?.cover_revision)) deck(updated);
      showChannelOptions();
      updateChannelLinks();
      render();
      renderExplore();
      renderSharedTrack();
      deviceSync.catalogReady();
      if (cur === null) {
        const last = account ? null : LS.get("last", null);
        const key = typeof last === "number" ? legacyChannel + ":" + last : last;
        const t = playable(key);
        if (t && (fromCache || activeChannels().includes(t.channel))) {
          cur = t.id;
          deck(t);
        }
      }
    }
  } catch (error) {
    if (version === loadVersion && (!poll || lastTrackList === undefined)) {
      loadError = error.message || "Could not load tracks.";
      render();
      renderExplore();
      renderSharedTrack();
    }
  } finally {
    if (version === loadVersion) loading = false;
  }
}

/* ---------- track actions ---------- */
const trackMenu = $("#track-menu");
let menuTrack;
let menuAnchor;

for (const button of $$(".current-menu")) {
  button.onclick = () => openTrackMenu(currentTrack, button);
}

function showPlatforms(show) {
  $("#track-actions").hidden = show;
  $("#track-platforms").hidden = !show;
  $("#track-view").setAttribute("aria-expanded", String(show));
  if (trackMenu.open) $(show ? "#track-apple" : "#track-view").focus();
}

$("#track-view").onclick = () => showPlatforms(true);
$("#track-back").onclick = () => showPlatforms(false);
trackMenu.oncancel = (event) => {
  if ($("#track-platforms").hidden) return;
  event.preventDefault();
  showPlatforms(false);
};

function openTrackMenu(track, opener) {
  if (!track) return;
  menuTrack = track;
  $("#track-menu-title").textContent = track.title;
  $("#track-download").href = mediaUrl("download", track.id);
  $("#track-download").hidden = track.ready === false;
  const channel = channelInfo.get(track.channel);
  const target = channel?.invite_only ? /^\d+$/.test(channel.telegram_channel_id || "") && `c/${channel.telegram_channel_id}`
    : /^[a-z0-9_]+$/.test(track.channel) && track.channel;
  const message = track.id.split(":").at(-1);
  const telegramUrl = target && /^\d+$/.test(message) ? `https://t.me/${target}/${message}` : null;
  showPlatforms(false);
  $("#track-view").hidden = !track.credits_revision;
  if (track.credits_revision) {
    const query = encodeURIComponent(track.title + " " + track.artist);
    const links = track.platform_links || {};
    $("#track-apple").href = links.apple || "https://music.apple.com/us/search?term=" + query;
    $("#track-spotify").href = links.spotify || "https://open.spotify.com/search/" + query;
    $("#track-soundcloud").href = links.soundcloud || "https://soundcloud.com/search/sounds?q=" + query;
    $("#track-youtube-music").href = links.youtube_music || "https://music.youtube.com/search?q=" + query;
  }
  for (const link of [$("#track-telegram"), $("#platform-telegram")]) {
    link.hidden = !telegramUrl || (link.id === "track-telegram" && !!track.credits_revision);
    if (link.hidden) link.removeAttribute("href");
    else link.href = telegramUrl;
  }
  $("#queue-next-label").textContent = queuedNext === track.id ? "Remove from next" : "Play next";
  trackMenu.showModal();
  menuAnchor = opener;
  positionTrackMenu();
}

function positionTrackMenu() {
  if (!trackMenu.open) return;
  if (!menuAnchor?.isConnected) return trackMenu.close();
  const anchor = menuAnchor.getBoundingClientRect();
  const { width, height } = trackMenu.getBoundingClientRect();
  const bottom = Math.min(innerHeight - 8, Math.max(height + 8, playerDock.getBoundingClientRect().top - 4));
  trackMenu.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + "px";
  trackMenu.style.top = Math.max(8, anchor.bottom + height + 4 <= bottom
    ? anchor.bottom + 4 : Math.min(anchor.top - height - 4, bottom - height)) + "px";
}

addEventListener("resize", positionTrackMenu);
new ResizeObserver(positionTrackMenu).observe(trackMenu);

trackMenu.onclick = (event) => {
  if (event.target === trackMenu || event.target.closest("a")) trackMenu.close();
};
$("#queue-next").onclick = () => {
  trackMenu.close();
  queueTrack(menuTrack.id);
};
function queueTrack(id) {
  if (deviceSync.queue(id)) return;
  queuedNext = queuedNext === id ? null : id;
  renderNext();
  deviceSync.publish();
  if (cur !== null) preload();
  toast(queuedNext ? "Playing next: " + byId(id).title : "Removed from next");
}
$("#track-share").onclick = () => {
  trackMenu.close();
  openShare(menuTrack);
};

/* ---------- blacklist ---------- */
const blacklistDialog = $("#blacklist-dialog");
const blacklistArtist = $("#blacklist-artist");
let blacklistTrack;

function blacklistEntries() {
  return Object.entries(blacklist).flatMap(([kind, entries]) =>
    [...entries].map(([key, label]) => ({ kind, key, label })));
}

function loadBlacklist(entries) {
  for (const list of Object.values(blacklist)) list.clear();
  for (const { kind, key, label } of entries) blacklist[kind].set(key, label);
  discardBlacklistedTracks();
  renderBlacklist();
}

function discardBlacklistedTracks() {
  if (currentTrack && isBlacklisted(currentTrack)) clearPlayer();
  else discardQueuedTracks(isBlacklisted);
}

function renderBlacklist() {
  const entries = blacklistEntries();
  $("#blacklist-empty").hidden = Boolean(entries.length);
  $("#blacklist-list").innerHTML = entries.map(({ kind, key, label }) => `<li>
    <div class="collection-main"><span><strong dir="auto">${esc(label)}</strong><small>${kind === "artist" ? "Singer" : "Song"}</small></span></div>
    <button type="button" class="btn" data-kind="${kind}" data-key="${esc(key)}" aria-label="Remove ${esc(label)} from blacklist">Remove</button>
  </li>`).join("");
}

async function changeBlacklist(entries, remove = false) {
  if (offlineListener) throw new Error("Connect to update your account blacklist.");
  const listener = account?.id;
  if (listener) await communityApi("/blacklist", remove ? "DELETE" : "PUT", remove ? entries[0] : entries);
  if (account?.id !== listener) return false;
  for (const { kind, key, label } of entries) {
    if (remove) blacklist[kind].delete(key);
    else blacklist[kind].set(key, label);
  }
  blacklistRevision++;
  if (listener) saveOfflineCatalog(navigator.serviceWorker?.controller);
  if (!listener) LS.set("blacklist", blacklistEntries());
  if (!remove) {
    blacklistDialog.close();
    finishFade();
  }
  discardBlacklistedTracks();
  renderBlacklist();
  render();
  renderExplore();
  renderSharedTrack();
  return true;
}

$("#track-blacklist").onclick = () => {
  blacklistTrack = menuTrack;
  trackMenu.close();
  $("#blacklist-description").textContent = `Are you sure you want to blacklist “${blacklistTrack.title}”?`;
  blacklistArtist.checked = false;
  blacklistArtist.disabled = !blacklistTrack.artistKey;
  $("#blacklist-artist-field").hidden = blacklistArtist.disabled;
  $("#blacklist-artist-label").textContent = `Blacklist singer: ${blacklistTrack.artist}`;
  setStatus("#blacklist-status", "");
  blacklistDialog.showModal();
};
$("#cancel-blacklist").onclick = () => blacklistDialog.close();
blacklistDialog.oncancel = (event) => {
  if ($("#confirm-blacklist").disabled) event.preventDefault();
};
$("#blacklist-form").onsubmit = async (event) => {
  event.preventDefault();
  const button = $("#confirm-blacklist");
  const cancel = $("#cancel-blacklist");
  const { id, title, artist, artistKey } = blacklistTrack;
  const page = menuAnchor?.closest("main > [id^=page-]");
  const entries = [{ kind: "track", key: id, label: blacklistText(title) || "Untitled track" }];
  if (blacklistArtist.checked) entries.push({ kind: "artist", key: artistKey, label: blacklistText(artist) });
  button.disabled = cancel.disabled = true;
  setStatus("#blacklist-status", "Saving…");
  try {
    if (await changeBlacklist(entries)) {
      if (page && !page.hidden && !menuAnchor?.isConnected) page.querySelector("h1")?.focus({ preventScroll: true });
      toast(entries.length === 2 ? "Song and singer blacklisted" : "Song blacklisted");
    }
  } catch (error) {
    formError("#blacklist-status", error.message);
  } finally {
    button.disabled = cancel.disabled = false;
  }
};

$("#blacklist-list").onclick = async ({ target }) => {
  const button = target.closest("button[data-kind]");
  if (!button) return;
  button.disabled = true;
  try {
    if (await changeBlacklist([button.dataset], true)) {
      if ($("#blacklist-title").getClientRects().length) $("#blacklist-title").focus({ preventScroll: true });
      toast("Removed from blacklist");
    }
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
};

/* ---------- track sharing ---------- */
const sharedKey = new URLSearchParams(location.search).get("track");
const trackHref = (id) => `/?track=${encodeURIComponent(id)}`;
const qr = $("#share-qr");
const qrDownload = $("#download-qr");

const sharedNotice = $("#shared-track");
let dismissed = false, sharedTimer, sharedSwipe;

function dismissShared() {
  dismissed = true;
  clearTimeout(sharedTimer);
  sharedNotice.hidden = true;
}

function renderSharedTrack() {
  if (sharedKey === null || dismissed) return;
  const track = playable(sharedKey);
  if (!track && !loadError && lastTrackList === undefined) return;
  if (sharedNotice.hidden && track && !account) shareBus?.postMessage({ type: "check", track: sharedKey });
  sharedNotice.hidden = false;
  sharedTimer ??= setTimeout(dismissShared, 5000);
  const cover = $("#shared-cover");
  cover.hidden = !track;
  if (track) {
    cover.onerror = () => { cover.onerror = null; cover.src = genArt(track); };
    cover.src = coverSrc(track);
  }
  $("#shared-title").textContent = track?.title || "";
  const channel = sharedKey.split(":")[0];
  const message = loadError || missingChannels.includes(channel)
    ? "Could not load the shared track. Try again."
    : byId(sharedKey) ? "This track is blacklisted." : "This shared track is unavailable.";
  $("#shared-details").textContent = track
    ? [track.artist, channelIdentity(channelInfo.get(channel) || { id: channel }), track.ready === false ? "Audio pending" : ""].filter(Boolean).join(" · ")
    : message;
  $(".shared-actions").hidden = !track;
  updateSharedNext();
}

function openShare(track) {
  if (!track) return;
  const link = new URL(location.pathname, location.origin);
  link.searchParams.set("track", track.id);
  $("#share-name").textContent = track.title;
  $("#share-link").value = link.href;
  $("#share-status").textContent = "";
  $("#qr-status").textContent = "Generating QR code…";
  qr.hidden = qrDownload.hidden = true;
  qrDownload.href = qr.src = mediaUrl("share-qr", track.id);
  $("#share-dialog").showModal();
}

qr.onload = () => {
  qr.hidden = qrDownload.hidden = false;
  $("#qr-status").textContent = "";
};
qr.onerror = () => {
  qr.hidden = qrDownload.hidden = true;
  $("#qr-status").textContent = "QR code unavailable. You can still copy the link.";
};
$("#copy-share").onclick = () => copyLink($("#share-link"), $("#share-status"));
// A shared link often opens in a fresh tab. Guests have no device sync.
const shareBus = "BroadcastChannel" in window ? new BroadcastChannel("music-share") : null;
const tabId = Math.random().toString(36).slice(2);
let playingTab;
function updateSharedNext() {
  if (sharedNotice.hidden) return;
  $("#shared-next").hidden = !(remoteState?.playing ?? !au.paused) && !playingTab;
}
if (shareBus) shareBus.onmessage = ({ data }) => {
  if (account) return;
  if (data.type === "check" && !au.paused && playable(data.track)) {
    shareBus.postMessage({ type: "playing", tab: tabId, track: data.track });
  } else if (data.type === "paused" && playingTab === data.tab) {
    playingTab = null;
    updateSharedNext();
  } else if (data.type === "playing" && sharedKey === data.track && !dismissed) {
    playingTab = data.tab;
    updateSharedNext();
  } else if (data.tab === tabId && !au.paused && playable(data.track)) {
    if (data.type === "next" && queuedNext !== data.track) queueTrack(data.track);
    if (data.type === "pause") au.pause();
  }
};
$("#shared-close").onclick = dismissShared;
$("#shared-play").onclick = () => {
  if (playingTab) shareBus.postMessage({ type: "pause", tab: playingTab, track: sharedKey });
  dismissShared();
  play(sharedKey);
};
$("#shared-next").onclick = () => {
  if (!account && au.paused && playingTab) {
    shareBus.postMessage({ type: "next", tab: playingTab, track: sharedKey });
  } else if ((remoteState ? remoteState.next : queuedNext) !== sharedKey) {
    queueTrack(sharedKey);
  }
  dismissShared();
};
sharedNotice.onpointerdown = e => {
  if (e.pointerType === "touch" && e.isPrimary) sharedSwipe = { id: e.pointerId, x: e.clientX, y: e.clientY };
};
sharedNotice.onpointercancel = () => { sharedSwipe = null; };
sharedNotice.onpointerup = e => {
  if (sharedSwipe?.id !== e.pointerId) return;
  const dx = Math.abs(e.clientX - sharedSwipe.x), dy = Math.abs(e.clientY - sharedSwipe.y);
  sharedSwipe = null;
  if (dx >= 48 && dx > dy * 1.3) {
    suppressSwipeClick = true;
    dismissShared();
  }
};
$("#share-dialog").onclick = (event) => {
  if (event.target === $("#share-dialog")) $("#share-dialog").close();
};

/* ---------- listening profile ---------- */
const sessionId = (() => {
  const id = Date.now().toString(36) + "-" + crypto.getRandomValues(new Uint32Array(2)).join("-");
  try {
    const reload = performance.getEntriesByType("navigation")[0]?.type === "reload";
    const saved = reload && sessionStorage.getItem("tw_active_session");
    sessionStorage.setItem("tw_active_session", saved || id);
    return saved || id;
  } catch {
    return id;
  }
})();
const guestSessionKey = "listening_" + sessionId;
const newListening = () => ({ started: Date.now(), seconds: 0, days: {}, tracks: {} });
let sessionKey = guestSessionKey;
let listening = LS.get(sessionKey, newListening());
let accountHistory = [];
let sample = null, playCounted = false, dirty = false, lastSave = 0, lastProfileRender = 0;
let pendingListeningSave;

function clearPlayer() {
  cancelTrackWait();
  stopListening(au);
  finishFade();
  A.forEach(releaseAudio);
  cur = currentTrack = pre = nextPick = queuedNext = playlistChannel = playlistTracks = null;
  channelQueue = null;
  hist = [];
  for (const dialog of [fullPlayer, trackMenu, $("#share-dialog"), $("#blacklist-dialog")]) if (dialog.open) dialog.close();
  for (const img of [$("#cover"), $("#dock-cover"), qr]) {
    img.onerror = null;
    img.removeAttribute("src");
    img.hidden = true;
  }
  document.body.classList.remove("has-track");
  $("#ttl").textContent = $("#dock-title").textContent = "Nothing playing";
  $("#art").textContent = "Choose a track from the library.";
  $("#dock-artist").textContent = $("#src").textContent = "";
  $("#follow-now").hidden = true;
  $("#cu").textContent = "0:00";
  $("#du").textContent = "—";
  setRange($("#seek"), 0);
  document.title = CFG.name;
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  refreshLyrics();
  favUI();
  deviceSync?.publish();
}

function switchListening(listener) {
  accountHistory = [];
  dirty = false;
  pendingListeningSave = undefined;
  if (!listener) {
    sessionKey = guestSessionKey;
    listening = LS.get(sessionKey, newListening());
    return;
  }
  sessionKey = "listening_" + Date.now().toString(36) + "-" + crypto.getRandomValues(new Uint32Array(2)).join("-");
  listening = newListening();
}

function startSample(a) {
  sample = { position: a.currentTime, time: performance.now() };
}

function recordListening(a) {
  if (!sample || a.seeking) return;
  const previous = sample;
  startSample(a);
  const elapsed = (sample.time - previous.time) / 1000;
  const advanced = (sample.position - previous.position) / a.playbackRate;
  if (advanced <= 0 || !Number.isFinite(advanced) || advanced > elapsed + .35) return;
  const track = currentTrack;
  if (!track) return;
  const date = new Date();
  const day = dayKey(date);
  const item = listening.tracks[track.id] ??= {
    title: [...track.title].slice(0, 300).join(""), artist: [...track.artist].slice(0, 300).join(""), seconds: 0, plays: 0,
  };
  if (!listening.seconds) listening.started = date.getTime();
  listening.seconds += advanced;
  listening.days[day] = (listening.days[day] || 0) + advanced;
  item.seconds += advanced;
  item.last_played = date.getTime();
  if (!playCounted) {
    item.plays++;
    const utcDay = Math.floor(date.getTime() / 86400000);
    const playsByDay = item.plays_by_day ??= {};
    playsByDay[utcDay] = (playsByDay[utcDay] || 0) + 1;
    if (offlineWorker) {
      const [channel, id] = track.id.split(":");
      const duration = durationOf(track) || a.duration;
      offlineWorker.then(worker => {
        if (catalogCleared) saveOfflineCatalog(worker);
        worker?.postMessage({ type: "track-played", channel, id, duration, managed: CFG.accounts });
      }).catch(() => {});
    }
  }
  playCounted = true;
  dirty = true;
  if (sample.time - lastSave >= 4000) saveListening();
  if (!$("#page-profile").hidden && sample.time - lastProfileRender >= 1000) renderProfile();
}

function saveListening() {
  if (!dirty || (account && !navigator.onLine)) return pendingListeningSave;
  dirty = false;
  lastSave = performance.now();
  if (!account) {
    if (offlineListener) return;
    LS.set(sessionKey, listening);
    return;
  }
  const key = sessionKey;
  pendingListeningSave = communityApi(`/listening/${key}`, "PUT", listening, true).catch(() => {
    if (key === sessionKey) dirty = true;
  });
  return pendingListeningSave;
}

function stopListening(a) {
  recordListening(a);
  sample = null;
  return saveListening();
}

addEventListener("pagehide", () => {
  recordListening(au);
  saveListening();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    recordListening(au);
    saveListening();
  }
});
addEventListener("storage", (event) => {
  if (event.key?.startsWith("tw_listening_") && !$("#page-profile").hidden) renderProfile();
});

function listeningSessions() {
  if (account) {
    const sessions = new Map(accountHistory);
    sessions.set(sessionKey, listening);
    return [...sessions].filter(([, session]) => session.seconds > 0)
      .sort(([, a], [, b]) => b.started - a.started);
  }
  const sessions = new Map([[sessionKey, listening]]);
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("tw_listening_")) continue;
      const name = key.slice(3);
      if (sessions.has(name)) continue;
      const session = LS.get(name, null);
      if (session?.seconds > 0) sessions.set(name, session);
    }
  } catch {}
  return [...sessions].filter(([, session]) => session.seconds > 0)
    .sort(([, a], [, b]) => b.started - a.started);
}

function renderProfile() {
  lastProfileRender = performance.now();
  const sessions = listeningSessions();
  const { tracks, artists, sources, total, streak, week } = summarizeListening(sessions);
  $("#session-time").textContent = fmt(listening.seconds);
  $("#total-time").textContent = fmt(total);
  $("#total-tracks").textContent = [...tracks.values()].reduce((plays, track) => plays + track.plays, 0).toLocaleString();
  $("#listening-streak").textContent = `${streak} ${streak === 1 ? "day" : "days"}`;
  const peak = Math.max(1, ...week.map((day) => day.seconds));
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const fullDay = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });
  $("#week-chart").innerHTML = week.map(({ date, seconds }) => `
    <li title="${esc(fullDay.format(date))} · ${fmt(seconds)}">
      <span class="chart-value">${fmt(seconds)}</span>
      <span class="chart-column" aria-hidden="true"><i style="--value:${seconds / peak * 100}%"></i></span>
      <span>${esc(weekday.format(date))}</span>
    </li>`).join("");

  const focusedTrack = document.activeElement?.dataset.historyTrack;
  const focusList = document.activeElement?.closest("#top-tracks, #recent-tracks");
  const historyTitle = (track) => {
    const id = /^\d+$/.test(track.id) && legacyChannel ? `${legacyChannel}:${track.id}` : track.id;
    const title = `<strong dir="auto">${esc(track.title)}</strong>`;
    return /^[a-z0-9_]{1,64}:\d+$/.test(id)
      ? `<a href="${trackHref(id)}" data-history-track="${id}">${title}</a>` : title;
  };
  const top = [...tracks.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 5);
  $("#top-empty").hidden = !!top.length;
  $("#top-tracks").innerHTML = top.map((track) => `
    <li>
      <div>${historyTitle(track)}<span>${fmt(track.seconds)}</span></div>
      <p dir="auto">${esc(track.artist || "Unknown artist")} · ${track.plays} ${track.plays === 1 ? "play" : "plays"}</p>
      <span class="track-meter" aria-hidden="true"><i style="--value:${track.seconds / top[0].seconds * 100}%"></i></span>
    </li>`).join("");

  const recent = [...tracks.values()].sort((a, b) => b.last_played - a.last_played).slice(0, 5);
  $("#recent-tracks").innerHTML = recent.map((track) => `<li>${historyTitle(track)}
    <small dir="auto">${esc(track.artist || "Unknown artist")}</small></li>`).join("") || "<li>No plays yet.</li>";
  if (focusedTrack) focusList?.querySelector(`[data-history-track="${CSS.escape(focusedTrack)}"]`)?.focus({ preventScroll: true });
  const topOf = (items) => [...items].sort((a, b) => b[1] - a[1])[0]?.[0];
  const source = topOf(sources);
  const insights = [
    ["Top artist", topOf(artists) || "—"], ["Top channel", source ? (channels.get(source) || "@" + source) : "—"],
    ["Channels followed", [...follows.keys()].filter((id) => channels.has(id)).length], ["Likes", favs.size],
  ];
  $("#profile-insights").innerHTML = insights.map(([label, value]) => `<div><dt>${label}</dt><dd dir="auto">${esc(value)}</dd></div>`).join("");

  const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  $("#sessions-empty").hidden = !!sessions.length;
  $("#session-list").innerHTML = sessions.map(([key, session]) => {
    const count = Object.keys(session.tracks).length;
    return `<li><div><strong>${esc(stamp.format(session.started))}</strong>
      <span>${count} ${count === 1 ? "track" : "tracks"}${key === sessionKey ? " · Current session" : ""}</span></div>
      <span>${fmt(session.seconds)}</span></li>`;
  }).join("");
}

const navToggle = $("#nav-toggle");
const navSidebar = navToggle.closest(".sidebar");
const navExpanded = () => navToggle.getAttribute("aria-expanded") === "true";
const closeNav = () => navToggle.setAttribute("aria-expanded", "false");
navToggle.onclick = () => navToggle.setAttribute("aria-expanded", String(!navExpanded()));
document.addEventListener("click", ({ target }) => {
  if (!navExpanded()) return;
  const link = target.closest("#main-nav a, .sidebar .brand");
  if (link || !navSidebar.contains(target)) closeNav();
  if (link?.matches("#main-nav a") && link.hash === location.hash) navToggle.focus();
});
document.addEventListener("focusin", ({ target }) => {
  if (navExpanded() && !navSidebar.contains(target)) closeNav();
});
navSidebar.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !navExpanded()) return;
  event.preventDefault();
  closeNav();
  navToggle.focus();
});
const mobileNavigation = matchMedia("(max-width: 700px), (pointer: coarse) and (max-height: 550px)");
mobileNavigation.addEventListener("change", closeNav);
const destinations = ["home", "library", "explore", "explore/~channels"];
const pageRoute = () => location.hash.slice(1) || (sharedKey ? "library" : "home");
let visibleRoute = pageRoute();
const pageMain = $("main");
let pageSwipe;
pageMain.addEventListener("pointerdown", (event) => {
  if (pageSwipe) resetDrag();
  if (!mobileNavigation.matches || event.pointerType !== "touch" || !event.isPrimary
      || navExpanded() || event.target.closest("input, select, textarea, [contenteditable], #home-library")
      || event.clientX <= 22 || event.clientX >= innerWidth - 22) return;
  const route = pageRoute();
  const index = destinations.indexOf(route);
  if (index >= 0) pageSwipe = { index, route, id: event.pointerId, x: event.clientX, y: event.clientY };
});
function resetDrag() {
  pageSwipe = null;
  const offset = pageMain.style.transform;
  pageMain.style.transform = "";
  if (offset && !REDUCED) pageMain.animate({ transform: [offset, "none"] }, { duration: 160, easing: "ease-out" });
}
pageMain.addEventListener("pointermove", event => {
  if (REDUCED || pageSwipe?.id !== event.pointerId) return;
  const dx = event.clientX - pageSwipe.x;
  if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(event.clientY - pageSwipe.y) * 1.35) return;
  const travel = destinations[pageSwipe.index - Math.sign(dx)] ? .42 : .1;
  pageMain.style.transform = `translate3d(${dx * travel}px,0,0)`;
});
pageMain.addEventListener("pointercancel", resetDrag);
pageMain.addEventListener("pointerup", (event) => {
  if (pageSwipe?.id !== event.pointerId) return;
  const { index, route, x, y } = pageSwipe;
  pageSwipe = null;
  if (route !== pageRoute()) return resetDrag();
  const dx = event.clientX - x, dy = event.clientY - y;
  if (Math.abs(dx) < 52 || Math.abs(dx) <= Math.abs(dy) * 1.35) return resetDrag();
  suppressSwipeClick = true;
  const direction = dx < 0 ? 1 : -1;
  const target = destinations[index + direction];
  if (!target) return resetDrag();
  location.hash = target;
});

// Keep the browse links in the same order as the swipe destinations.
const browseLinks = $(".home-links");
for (const header of $$("#page-library .library > .page-head, #page-explore > .page-head")) {
  header.after(browseLinks.cloneNode(true));
}

// Channel details can be opened from any browse list. Keep the entry
// position only for that trip, so a direct link still leads back to Discover.
let channelOrigin;
pageMain.addEventListener("click", (event) => {
  const link = event.target.closest(':is(#list, #explore-content) a[href^="#explore/"]');
  if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  channelOrigin = { route: pageRoute(), detail: link.hash.slice(1), y: scrollY };
});

function showPage(focus = false) {
  pageMain.style.transform = "";
  pageSwipe = null;
  visibleRoute = pageRoute();
  const route = pageRoute();
  const requested = route.split(/[/?]/, 1)[0];
  const page = requested === "account" ? "profile"
    : ["library", "settings", "profile", "explore", "invite", "notifications"].includes(requested) ? requested : "home";
  const navRoute = route.startsWith("explore/~playlists") ? "explore/~playlists"
    : page === "explore" && route.startsWith("explore/") ? "explore/~channels" : page;
  for (const link of $$(".navigation a, .home-links a")) {
    if (link.hash === "#" + navRoute) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const section of $$("main > [id^=page-]")) {
    section.hidden = section.id !== "page-" + page;
  }
  placeNowPanel();
  if (page === "library") renderLibraryRows();
  const returnY = channelOrigin?.route === route ? channelOrigin.y : 0;
  if (channelOrigin?.detail !== route) channelOrigin = undefined;
  if (page === "explore") {
    const origin = channelOrigin?.route || (route.startsWith("explore/~playlists/") ? "explore/~playlists" : "explore/~channels");
    const back = $("#explore-back");
    back.href = "#" + origin;
    back.textContent = "← " + (origin.startsWith("explore/~playlists") ? "Playlists" : origin === "library" ? "Library" : origin === "explore" ? "For You" : "Discover channels");
  }
  if (page === "profile") renderProfile();
  renderCommunityPage(page);
  if (focus) {
    closeNav();
    window.scrollTo(0, returnY);
    $(`#${page}-title`).focus({ preventScroll: true });
  }
}
addEventListener("hashchange", () => {
  const from = destinations.indexOf(visibleRoute), to = destinations.indexOf(pageRoute());
  const direction = from < 0 || to < 0 ? 0 : Math.sign(to - from);
  closeNav();
  if (REDUCED) return showPage(true);
  if (direction && mobileNavigation.matches && document.startViewTransition && !document.querySelector("dialog[open]")) {
    // Continue from the dragged position so the two snapshots meet at the edge.
    const dragged = pageMain.style.transform ? pageMain.getBoundingClientRect().left - pageMain.offsetLeft : 0;
    document.documentElement.style.setProperty("--slide", (direction * innerWidth + dragged) + "px");
    document.startViewTransition(() => showPage(true));
    return;
  }
  showPage(true);
  pageMain.animate([
    { transform: direction ? `translateX(${direction * 36}px)` : "translateY(10px)", opacity: .45 },
    { transform: "none", opacity: 1 }
  ], { duration: 260, easing: "cubic-bezier(.22,.7,.25,1)" });
});
$("#retry").onclick = () => load();
$("#home-retry").onclick = () => load();

function initChrome() {
  document.title = CFG.name;
  const f = $("#foot");
  if (CFG.footerText) {
    const sp = document.createElement("span");
    sp.textContent = CFG.footerText;
    f.append(sp);
  }
  for (const l of CFG.footerLinks) {
    if (!/^https?:\/\//i.test(l.url)) continue;
    const a = document.createElement("a");
    a.href = l.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = l.label;
    f.append(a);
  }
}
initChrome();
setTheme(S.theme);
setVol(S.vol);
setToggle("#shuf", "shuf");
setToggle("#rep", "rep");
favUI();
addEventListener("resize", resizeBg);
resizeViz();
requestAnimationFrame(frame);
