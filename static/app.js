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
    name: "TTV Music",
    channel: "",
    channelTitle: "",
    theme: "terminal",
    footerText: "",
    footerLinks: [],
  },
  window.__CFG || {},
);
const REDUCED = matchMedia("(prefers-reduced-motion:reduce)").matches;
const MONO = 'ui-monospace,Menlo,Consolas,"Courier New",monospace';

/* ---------- themes ---------- */
const SLUG =
  CFG.name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "music";
const TH = {
  terminal: { h1: SLUG + ":~$", viz: ["ascii", "scope", "off"], band: 0.74 },
  spotify: { h1: CFG.name, viz: ["bars", "off"], band: 0.89 },
  cyberpunk: {
    h1: CFG.name.toUpperCase().replace(/\s+/g, "//"),
    viz: ["ring", "bars", "wave", "off"],
    city: true,
  },
  study: { h1: CFG.name, viz: ["calm", "off"] },
};
const THEMES = Object.keys(TH);

/* ---------- icons ---------- */
const IC = {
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
  viz: ["M5 20V10M10 20V4M15 20v-8M20 20V8"],
  dl: ["M12 3v12m0 0-4-4m4 4 4-4M4 21h16"],
  vol: ["M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"],
  mute: ["M4 9v6h4l5 4V5L8 9H4zM17 9l5 6M22 9l-5 6"],
};
const ic = (n, fill) => {
  const [d, f] = IC[n];
  return `<svg viewBox="0 0 24 24" fill="${f || fill ? "currentColor" : "none"}" stroke="${f ? "none" : "currentColor"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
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
  unlocked = false;
const SILENT =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=";
const S = {
  vol: LS.get("vol", 1),
  shuf: LS.get("shuf", false),
  rep: LS.get("rep", false),
  theme: LS.get("theme", CFG.theme),
  viz: 0,
  sort: LS.get("sort", "new"),
  favOnly: false,
};
const favs = new Set(LS.get("favs", []));
let T = [],
  V = [],
  cur = null,
  hist = [],
  muted = false,
  E = 0;
const byId = (id) => T.find((t) => t.id === id);
const fmt = (s) => {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return (
    (h ? h + ":" + String(m).padStart(2, "0") : m) +
    ":" +
    String(s % 60).padStart(2, "0")
  );
};
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const pct = (el, v) => el.style.setProperty("--p", v + "%");
let tt;
const toast = (m) => {
  const t = $("#toast");
  t.textContent = m;
  t.classList.add("show");
  clearTimeout(tt);
  tt = setTimeout(() => t.classList.remove("show"), 1400);
};

/* ---------- theme switching ---------- */
let CA = "255,176,0",
  CB = "255,208,90";
function setTheme(n) {
  if (!TH[n]) n = TH[CFG.theme] ? CFG.theme : "terminal";
  S.theme = n;
  S.viz = 0;
  LS.set("theme", n);
  document.documentElement.dataset.theme = n;
  const h = $("#h1");
  h.textContent = TH[n].h1;
  h.dataset.t = TH[n].h1;
  const cs = getComputedStyle(document.documentElement);
  CA = cs.getPropertyValue("--a-rgb").trim();
  CB = cs.getPropertyValue("--b-rgb").trim();
  $$(".seg button").forEach((b) =>
    b.setAttribute("aria-pressed", b.dataset.th === n),
  );
  document.querySelector("meta[name=theme-color]").content = cs
    .getPropertyValue("--bg")
    .trim();
  if (TH[n].city) resizeBg();
  else bx.clearRect(0, 0, bg.width, bg.height);
}
$$(".seg button").forEach((b) => (b.onclick = () => setTheme(b.dataset.th)));

/* ---------- covers ---------- */
const artCache = {};
function genArt(t) {
  if (artCache[t.id]) return artCache[t.id];
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d");
  let s = (t.id * 2654435761) >>> 0;
  const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const h = (t.id * 47) % 360;
  const g = x.createLinearGradient(0, 0, 256, 256);
  g.addColorStop(0, `hsl(${h} 90% 50%)`);
  g.addColorStop(1, `hsl(${(h + 80) % 360} 90% 22%)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  x.strokeStyle = "rgba(255,255,255,.12)";
  for (let i = 0; i < 256; i += 16) {
    x.beginPath();
    x.moveTo(i, 0);
    x.lineTo(i, 256);
    x.moveTo(0, i);
    x.lineTo(256, i);
    x.stroke();
  }
  for (let i = 0; i < 14; i++) {
    x.fillStyle = `hsla(${(h + r() * 120) % 360},100%,${40 + r() * 30}%,${0.15 + r() * 0.35})`;
    x.fillRect(r() * 256, r() * 256, 20 + r() * 120, 3 + r() * 14);
  }
  x.font = "700 150px Impact,Bahnschrift,sans-serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  const ch = (t.title.match(/[\p{L}\p{N}]/u) || ["#"])[0].toUpperCase();
  x.fillStyle = "rgba(0,0,0,.35)";
  x.fillText(ch, 134, 138);
  x.fillStyle = "#fff";
  x.fillText(ch, 128, 130);
  return (artCache[t.id] = c.toDataURL("image/jpeg", 0.8));
}
const coverSrc = (t) => (t.cover ? "/api/cover/" + t.id : genArt(t));
// average colour of the cover tints the spotify/study backgrounds
$("#cover").onload = () => {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const x = c.getContext("2d");
    x.drawImage($("#cover"), 0, 0, 8, 8);
    const p = x.getImageData(0, 0, 8, 8).data;
    let r = 0,
      g = 0,
      b = 0;
    for (let i = 0; i < p.length; i += 4) {
      r += p[i];
      g += p[i + 1];
      b += p[i + 2];
    }
    const n = (p.length / 4) * 1.5;
    document.documentElement.style.setProperty(
      "--tint",
      `${(r / n) | 0},${(g / n) | 0},${(b / n) | 0}`,
    );
  } catch {}
};

/* ---------- audio graph ---------- */
let ctx, an, fd, td;
const IOS =
  /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function initAudio() {
  if (ctx || IOS) return;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    an = ctx.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.8;
    A.forEach((a) => ctx.createMediaElementSource(a).connect(an));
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
  const o = A[1 - ai];
  o.src = SILENT;
  o.play()
    .then(() => o.pause())
    .catch(() => {});
}
function play(id, fromHist) {
  const t = byId(id);
  if (!t) return;
  initAudio();
  unlock();
  if (ctx && ctx.state === "suspended") ctx.resume();
  if (!fromHist && cur !== null && cur !== id) hist.push(cur);
  cur = id;
  nextPick = null;
  LS.set("last", id);
  const o = A[1 - ai];
  if (pre && pre.id === id && o.src && !o.error) {
    // the next track is already buffered in the idle element: switch to it
    const old = au;
    au = o;
    ai = 1 - ai;
    pre = null;
    old.pause();
    old.removeAttribute("src");
    old.load();
    au.currentTime = 0;
    au.play().catch(() => {});
    if (isFinite(au.duration)) $("#du").textContent = fmt(au.duration);
  } else {
    pre = null;
    au.src = "/api/stream/" + id;
    au.play().catch(() => {});
  }
  deck(t);
}
function deck(t) {
  $("#ttl").textContent = t.title;
  $("#art").textContent = t.artist || "Unknown artist";
  $("#cover").src = coverSrc(t);
  $("#cover").onerror = () => {
    $("#cover").onerror = null;
    $("#cover").src = genArt(t);
  };
  document.title = t.title + " // " + CFG.name;
  $$("li.cur").forEach((e) => e.classList.remove("cur"));
  const li = document.querySelector(`li[data-id="${t.id}"]`);
  if (li) {
    li.classList.add("cur");
    li.scrollIntoView({ block: "nearest" });
  }
  const n = pickNext();
  $("#nxt").textContent = n != null ? "Up next: " + byId(n).title : "";
  favUI();
  if ("mediaSession" in navigator)
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist || "TIROK",
      album: CFG.channelTitle || CFG.channel || CFG.name,
      artwork: t.cover
        ? [{ src: "/api/cover/" + t.id, sizes: "320x320", type: "image/jpeg" }]
        : [],
    });
}
function nextId(d) {
  if (!V.length) return null;
  const i = V.findIndex((t) => t.id === cur);
  if (i < 0) return V[0].id;
  return V[(i + d + V.length) % V.length].id;
}
function step(d) {
  if (!V.length) return;
  if (d < 0) {
    if (au.currentTime > 3) {
      au.currentTime = 0;
      return;
    }
    const h = hist.pop();
    if (h !== undefined && byId(h)) return play(h, true);
  }
  if (d > 0) {
    const n = pickNext();
    if (n != null) return play(n);
  }
  play(nextId(d));
}
function pickNext() {
  // the next track is decided early so it can be preloaded (and shown as "Up next")
  if (nextPick !== null && nextPick !== cur && V.some((t) => t.id === nextPick))
    return nextPick;
  nextPick = null;
  if (!V.length) return null;
  if (S.shuf && V.length > 1) {
    let id;
    do {
      id = V[Math.floor(Math.random() * V.length)].id;
    } while (id === cur);
    nextPick = id;
  } else nextPick = nextId(1);
  return nextPick;
}
function preload() {
  if (navigator.connection && navigator.connection.saveData) return;
  const id = pickNext();
  if (id == null || id === cur || (pre && pre.id === id)) return;
  const o = A[1 - ai];
  o.src = "/api/stream/" + id;
  o.preload = "auto";
  o.load();
  pre = { id };
}
function toggle() {
  if (!au.src) {
    if (cur !== null && byId(cur)) play(cur);
    else if (V.length) play(V[0].id);
    return;
  }
  au.paused ? (initAudio(), ctx && ctx.resume(), au.play()) : au.pause();
}

/* ---------- list ---------- */
function render() {
  const q = $("#q").value.trim().toLowerCase();
  V = T.filter(
    (t) =>
      (!S.favOnly || favs.has(t.id)) &&
      (t.title + " " + t.artist).toLowerCase().includes(q),
  );
  const o = {
    new: (a, b) => b.id - a.id,
    old: (a, b) => a.id - b.id,
    az: (a, b) => a.title.localeCompare(b.title),
    long: (a, b) => b.duration - a.duration,
  };
  V.sort(o[S.sort]);
  nextPick = null;
  $("#list").innerHTML = V.map(
    (
      t,
      i,
    ) => `<li data-id="${t.id}" class="${t.id === cur ? "cur" : ""}" tabindex="0" style="--h:${(t.id * 47) % 360}">
    <span class="n">${i + 1}</span>
    <div class="th">${t.cover ? `<img loading="lazy" src="/api/cover/${t.id}" alt="">` : ""}</div>
    <div class="m"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist || "Unknown artist")}</div></div>
    <span class="eq"><i></i><i></i><i></i></span><span class="d">${fmt(t.duration)}</span>
    <button class="mini f ${favs.has(t.id) ? "on" : ""}" data-f aria-label="Favorite">${ic("heart", favs.has(t.id))}</button>
    <a class="mini" href="/api/download/${t.id}" download aria-label="Download">${ic("dl")}</a></li>`,
  ).join("");
  $("#st").textContent = V.length
    ? `${V.length} of ${T.length} tracks`
    : T.length
      ? "Nothing matches."
      : "No tracks yet. The server may still be syncing the channel.";
}
$("#list").onclick = (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  const id = +li.dataset.id;
  if (e.target.closest("[data-f]")) {
    toggleFav(id);
    return;
  }
  if (e.target.closest("a")) return;
  play(id);
};
$("#list").onkeydown = (e) => {
  if (e.key === "Enter" && e.target.matches("li")) play(+e.target.dataset.id);
};
$("#q").oninput = render;
$("#sort").value = S.sort;
$("#sort").onchange = (e) => {
  S.sort = e.target.value;
  LS.set("sort", S.sort);
  render();
};
$("#favf").onclick = (e) => {
  S.favOnly = !S.favOnly;
  e.currentTarget.setAttribute("aria-pressed", S.favOnly);
  e.currentTarget.classList.toggle("on", S.favOnly);
  render();
};

function toggleFav(id) {
  favs.has(id) ? favs.delete(id) : favs.add(id);
  LS.set("favs", [...favs]);
  const b = document.querySelector(`li[data-id="${id}"] [data-f]`);
  if (b) {
    b.classList.toggle("on", favs.has(id));
    b.innerHTML = ic("heart", favs.has(id));
  }
  favUI();
  toast(favs.has(id) ? "Added to favorites" : "Removed from favorites");
}
function favUI() {
  const on = cur !== null && favs.has(cur);
  $("#fav").classList.toggle("on", on);
  $("#fav").setAttribute("aria-pressed", on);
  $("#fav").innerHTML = `<span>${ic("heart", on)}</span>`;
}

/* ---------- controls ---------- */
$("#pp").onclick = toggle;
$("#prev").onclick = () => step(-1);
$("#next").onclick = () => step(1);
function setToggle(id, key) {
  const b = $(id);
  b.classList.toggle("on", S[key]);
  b.setAttribute("aria-pressed", S[key]);
  LS.set(key, S[key]);
}
$("#shuf").onclick = () => {
  S.shuf = !S.shuf;
  nextPick = null;
  setToggle("#shuf", "shuf");
  toast("Shuffle " + (S.shuf ? "on" : "off"));
  if (cur !== null) deck(byId(cur));
};
$("#rep").onclick = () => {
  S.rep = !S.rep;
  setToggle("#rep", "rep");
  toast("Repeat " + (S.rep ? "on" : "off"));
};
$("#fav").onclick = () => {
  if (cur !== null) toggleFav(cur);
};
$("#vizb").onclick = () => {
  const M = TH[S.theme].viz;
  S.viz = (S.viz + 1) % M.length;
  toast("Visualizer: " + M[S.viz]);
};
function setVol(v) {
  S.vol = Math.max(0, Math.min(1, v));
  A.forEach((a) => (a.volume = S.vol));
  $("#vol").value = S.vol;
  pct($("#vol"), S.vol * 100);
  LS.set("vol", S.vol);
  $("#mute").innerHTML = ic(S.vol === 0 || muted ? "mute" : "vol");
}
$("#vol").oninput = (e) => {
  muted = false;
  A.forEach((a) => (a.muted = false));
  setVol(+e.target.value);
};
$("#mute").onclick = () => {
  muted = !muted;
  A.forEach((a) => (a.muted = muted));
  $("#mute").innerHTML = ic(muted ? "mute" : "vol");
};
let drag = false;
$("#seek").addEventListener("pointerdown", () => (drag = true));
$("#seek").addEventListener("pointerup", () => (drag = false));
$("#seek").oninput = (e) => {
  const v = e.target.value;
  pct(e.target, v / 10);
  if (au.duration) {
    au.currentTime = (au.duration * v) / 1000;
    $("#cu").textContent = fmt(au.currentTime);
  }
};

let lastPos = 0;
A.forEach((a) => {
  const g =
    (f) =>
    (...x) => {
      if (a === au) f(...x);
    }; // only the active element drives the UI
  a.onplay = g(() => {
    document.body.classList.add("playing");
    $("#pp").innerHTML = ic("pause");
    $("#pp").setAttribute("aria-label", "Pause");
  });
  a.onpause = g(() => {
    document.body.classList.remove("playing");
    $("#pp").innerHTML = ic("play");
    $("#pp").setAttribute("aria-label", "Play");
  });
  a.onwaiting = g(() => $("#pp").classList.add("buf"));
  a.onplaying = a.oncanplay = g(() => $("#pp").classList.remove("buf"));
  a.onloadedmetadata = g(() => ($("#du").textContent = fmt(a.duration)));
  a.onerror = g(() => {
    $("#pp").classList.remove("buf");
    toast("Could not load this track");
  });
  a.onended = g(() => (S.rep ? ((a.currentTime = 0), a.play()) : step(1)));
  a.ontimeupdate = g(() => {
    if (!drag) {
      const v = a.duration ? (a.currentTime / a.duration) * 1000 : 0;
      $("#seek").value = v;
      pct($("#seek"), v / 10);
    }
    $("#cu").textContent = fmt(a.currentTime);
    if (a.currentTime > 3 && !(pre && pre.id === nextPick)) preload();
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
  h("play", () => au.play());
  h("pause", () => au.pause());
  h("previoustrack", () => step(-1));
  h("nexttrack", () => step(1));
  h("seekto", (d) => {
    au.currentTime = d.seekTime;
  });
  h("seekbackward", () => (au.currentTime -= 10));
  h("seekforward", () => (au.currentTime += 10));
}

/* ---------- help + keys ---------- */
const help = (on) => $("#help").classList.toggle("show", on);
$("#helpb").onclick = () => help(true);
$("#help").onclick = (e) => {
  if (e.target.id === "help") help(false);
};
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.matches("input[type=search],select")) {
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
    au.currentTime += 10;
  } else if (e.key === "ArrowLeft" && !e.target.matches("input")) {
    au.currentTime -= 10;
  } else if (e.key === "ArrowUp" && !e.target.matches("input")) {
    e.preventDefault();
    setVol(S.vol + 0.05);
  } else if (e.key === "ArrowDown" && !e.target.matches("input")) {
    e.preventDefault();
    setVol(S.vol - 0.05);
  } else if (k === "m") $("#mute").click();
  else if (k === "s") $("#shuf").click();
  else if (k === "r") $("#rep").click();
  else if (k === "f") $("#fav").click();
  else if (k === "v") $("#vizb").click();
  else if (k === "t") {
    setTheme(THEMES[(THEMES.indexOf(S.theme) + 1) % THEMES.length]);
    toast("Theme: " + S.theme);
  } else if (e.key === "/") {
    e.preventDefault();
    $("#q").focus();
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
  VK = Math.min(devicePixelRatio || 1, 2);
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
  const M = TH[S.theme].viz,
    mode = M[S.viz % M.length];
  if (mode === "off") return;
  const f = d.f,
    cx = w / 2,
    cy = h / 2,
    band = TH[S.theme].band;
  c.lineCap = "round";
  if (mode === "ring") {
    const N = 84,
      r0 = w * 0.365,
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
          len = 2 * VK + v * w * 0.1;
        c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        c.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      }
      c.stroke();
    }
    c.shadowBlur = 0;
    c.lineWidth = VK * 1.5;
    c.strokeStyle = `rgba(${CB},${0.35 + E * 0.5})`;
    c.beginPath();
    c.arc(cx, cy, r0 - 8 * VK - E * 10 * VK, 0, 7);
    c.stroke();
    c.setLineDash([3 * VK, 12 * VK]);
    c.lineDashOffset = -t * 0.02;
    c.strokeStyle = `rgba(${CA},.7)`;
    c.beginPath();
    c.arc(cx, cy, r0 - 22 * VK, 0, 7);
    c.stroke();
    c.setLineDash([]);
  } else if (mode === "bars" && !band) {
    const N = 56,
      bw = w / N;
    const g = c.createLinearGradient(0, h, 0, h * 0.45);
    g.addColorStop(0, `rgb(${CA})`);
    g.addColorStop(1, `rgb(${CB})`);
    c.fillStyle = g;
    c.shadowBlur = 8 * VK;
    c.shadowColor = `rgb(${CB})`;
    for (let i = 0; i < N; i++) {
      const v = f[2 + Math.floor(Math.pow(i / N, 1.6) * 220)] / 255,
        bh = Math.max(2 * VK, v * h * 0.5);
      c.fillRect(i * bw + bw * 0.15, h - bh, bw * 0.7, bh);
    }
    c.shadowBlur = 0;
  } else if (mode === "bars") {
    // spotify: rounded bars in the band under the cover
    const top = h * band,
      mh = h - top - 2 * VK,
      N = 34,
      bw = w / N;
    c.fillStyle = `rgb(${CA})`;
    c.beginPath();
    for (let i = 0; i < N; i++) {
      const v = f[2 + Math.floor(Math.pow(i / N, 1.6) * 200)] / 255,
        bh = Math.max(3 * VK, v * mh),
        x = i * bw + bw * 0.2;
      c.roundRect
        ? c.roundRect(x, h - bh - 2 * VK, bw * 0.6, bh, bw * 0.3)
        : c.rect(x, h - bh - 2 * VK, bw * 0.6, bh);
    }
    c.fill();
  } else if (mode === "ascii") {
    // terminal: block characters
    const fs = Math.max(10, Math.round(w / 52));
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
    wave(d, h * (band + (1 - band) / 2), h * (1 - band) * 0.45, false, false);
  } else if (mode === "wave") {
    wave(d, cy, h * 0.32, true, true);
  } else if (mode === "calm") {
    for (let i = 0; i < 3; i++) {
      c.strokeStyle = `rgba(${CA},${0.24 - i * 0.06})`;
      c.lineWidth = VK * (1.6 - i * 0.35);
      c.beginPath();
      c.arc(
        cx,
        cy,
        w * 0.27 +
          i * w * 0.035 +
          E * w * 0.03 * (i + 1) +
          Math.sin(t * 0.0007 + i) * w * 0.006,
        0,
        7,
      );
      c.stroke();
    }
  }
}

/* ---------- main loop ---------- */
const frame$ = $("#cframe");
let lastSx = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (document.hidden) return;
  const d = signal(t);
  E += (d.bass - E) * 0.25;
  if (TH[S.theme].city && !REDUCED) drawBg(t, E);
  drawViz(d, t);
  if (S.theme === "cyberpunk") {
    const sx = Math.round(E * E * 7 * 10) / 10;
    if (Math.abs(sx - lastSx) > 0.2) {
      lastSx = sx;
      frame$.style.setProperty("--sx", sx + "px");
    }
  }
}

/* ---------- data ---------- */
let lastTrackList;
async function load(poll) {
  try {
    const r = await fetch(
      "/api/tracks",
      poll ? { headers: { "X-Poll": "1" } } : undefined,
    );
    if (r.status === 503) {
      if (!poll) {
        const data = await r.json();
        $("#st").textContent =
          data.error === "busy"
            ? "The server is at its hourly listener limit. Try again later."
            : data.detail || "The music library is unavailable. Try again later.";
        $("#stats").textContent = "Library unavailable";
      }
      return false;
    }
    if (!r.ok) throw new Error("Could not load tracks");
    const data = await r.text();
    if (data !== lastTrackList) {
      T = JSON.parse(data);
      lastTrackList = data;
      render();
      stats();
    }
    return true;
  } catch {
    if (!poll) {
      $("#st").textContent = "Could not load tracks.";
      $("#stats").textContent = "Library unavailable";
    }
    return false;
  }
}
function stats() {
  const dur = T.reduce((a, t) => a + t.duration, 0),
    sz = T.reduce((a, t) => a + t.size, 0);
  $("#stats").textContent = T.length
    ? `${T.length} tracks / ${Math.floor(dur / 3600)}h ${Math.floor((dur % 3600) / 60)}m / ${(sz / 1048576).toFixed(0)} MB`
    : "No tracks yet";
}

/* ---------- boot (terminal + cyberpunk only) ---------- */
const CH = CFG.channel || CFG.name;
const BOOT = {
  terminal: {
    lines: [
      `${SLUG}:~$ mount -t telegram t.me/${esc(CH)} /mnt/music`,
      "scanning for audio files...",
    ],
    done: (n) => `${n} files found\nready.`,
  },
  cyberpunk: {
    lines: [
      `> establishing link to <b>${esc(CH)}</b>`,
      "> decrypting audio index",
    ],
    done: (n) => `> <b>${n}</b> tracks indexed\n> link stable`,
  },
};
async function boot(ready) {
  const el = $("#boot"),
    cfg = BOOT[S.theme];
  if (!cfg || REDUCED || sessionStorage.getItem("tw_boot")) {
    el.remove();
    return;
  }
  const out = $("#bt");
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    sessionStorage.setItem("tw_boot", "1");
    el.classList.add("out");
    setTimeout(() => el.remove(), 600);
  };
  el.onclick = finish;
  addEventListener("keydown", finish, { once: true });
  for (const l of cfg.lines) {
    out.innerHTML += l + "\n";
    await new Promise((r) => setTimeout(r, 380));
  }
  await Promise.race([ready, new Promise((r) => setTimeout(r, 2500))]);
  out.innerHTML += cfg.done(T.length);
  $("#bh").hidden = false;
  setTimeout(finish, 3500);
}

/* ---------- init ---------- */
function initChrome() {
  document.title = CFG.name;
  if (CFG.channel) {
    const s = $("#src"),
      a = document.createElement("a");
    a.href = "https://t.me/" + encodeURIComponent(CFG.channel);
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent =
      (CFG.channelTitle ? CFG.channelTitle + " " : "") + "@" + CFG.channel;
    s.append("from ", a);
  }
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
const ready = load().then(() => {
  const last = LS.get("last", null);
  const t = last && byId(last);
  if (t) {
    cur = t.id;
    deck(t);
  }
});
boot(ready);
setInterval(() => load(true), 300000);
