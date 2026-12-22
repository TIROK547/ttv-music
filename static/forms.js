const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

async function requestApi(path, method = "GET", body, { listener, keepalive = false, poll = false, signal } = {}) {
  const json = body === undefined || body instanceof Blob ? undefined : JSON.stringify(body);
  const headers = { "X-TTV-Request": "1" };
  if (listener) headers["X-TTV-Listener"] = listener;
  if (poll) headers["X-Poll"] = "1";
  if (json !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch("/api" + path, {
      method, headers, signal, body: json ?? body, cache: "no-store", keepalive: keepalive && json?.length < 40000,
    });
  } catch {
    throw new Error("Could not connect. Try again when you're online.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : response.status === 422
      ? "Check the format and length of the fields and try again." : "This action is unavailable. Try again later.");
  }
  return data;
}

function setStatus(selector, message, error = false) {
  const element = document.querySelector(selector);
  element.textContent = message;
  element.classList.toggle("form-error", error);
}

const passwordField = (label, name = "password", autocomplete = "current-password") =>
  `<div class="password-field">
    <label>${label}<input type="password" name="${name}" autocomplete="${autocomplete}" required minlength="8" maxlength="128" autocapitalize="none" spellcheck="false"></label>
    <button class="password-toggle" type="button" aria-label="Show ${label.toLowerCase()}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
        <path class="eye-slash" d="M3 3L21 21"/>
      </svg>
    </button>
  </div>`;

document.addEventListener("click", (event) => {
  const button = event.target.closest(".password-toggle");
  if (!button) return;
  const input = button.parentElement.querySelector("input");
  const reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  button.setAttribute("aria-label", (reveal ? "Hide " : "Show ") + input.labels[0].textContent.trim().toLowerCase());
});
const usernameField = (value = "") => `<label>Username<input name="username" value="${esc(value)}" autocomplete="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_]+" autocapitalize="none" spellcheck="false"></label>`;
const submit = (text) => `<button class="btn primary" type="submit">${text}</button>`;

function parseChannel(input, allowInvite = false) {
  const text = input.trim();
  const invite = text.match(/^(?:https?:\/\/)?(?:www\.)?t\.me\/(?:\+|joinchat\/)([A-Za-z0-9_-]{1,100})\/?$/i);
  if (allowInvite && invite) return { invite: invite[1] };
  const id = text.replace(/^(?:https?:\/\/)?(?:www\.)?t\.me\//i, "").replace(/^@|\/$/g, "").toLowerCase();
  if (/^[a-z0-9_]{1,64}$/.test(id)) return { id };
  throw new Error(allowInvite ? "Enter a Telegram @username, public channel link, or invite link."
    : "Enter a public Telegram username or t.me/username link.");
}

async function copyLink(input, status) {
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = "Link copied.";
  } catch {
    input.focus();
    input.select();
    status.textContent = "Select Copy on your device to copy the link.";
  }
}

function showFormError(message) {
  const parent = document.querySelector("dialog:modal") || document.body;
  let alert = parent.querySelector(":scope > .form-alert");
  if (!alert) {
    alert = document.createElement("div");
    alert.className = "form-alert";
    alert.innerHTML = '<strong role="alert"></strong><button class="btn" type="button" aria-label="Dismiss error">×</button>';
    alert.querySelector("button").onclick = () => { alert.hidden = true; };
    parent.prepend(alert);
  }
  alert.hidden = false;
  alert.querySelector("strong").textContent = message;
  clearTimeout(alert.dismissTimer);
  alert.dismissTimer = setTimeout(() => { alert.hidden = true; }, 8000);
}

function formError(selector, message) {
  if (document.querySelector(selector)) setStatus(selector, message, true);
  showFormError(message);
}

document.addEventListener("invalid", ({ target }) => {
  if (target.form && target === target.form.querySelector(":invalid")) showFormError(target.validationMessage);
}, true);

document.addEventListener("input", ({ target }) => {
  if (!target.form) return;
  const alert = (target.closest("dialog:modal") || document.body).querySelector(":scope > .form-alert");
  if (alert) alert.hidden = true;
});

const cookieNotice = document.querySelector("#cookie-notice");
if (cookieNotice) {
  const version = cookieNotice.dataset.version;
  const storageKey = "ttv_cookie_notice";
  cookieNotice.hidden = false;
  try { cookieNotice.hidden = localStorage.getItem(storageKey) === version; } catch {}
  cookieNotice.querySelector("button").onclick = () => {
    try { localStorage.setItem(storageKey, version); } catch {}
    cookieNotice.hidden = true;
    cookieNotice.dispatchEvent(new Event("dismiss"));
  };
}

const dayKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");

function summarizeListening(sessions) {
  const days = new Map(), tracks = new Map(), artists = new Map(), sources = new Map();
  let total = 0;
  for (const [, session] of sessions) {
    total += session.seconds;
    for (const [day, seconds] of Object.entries(session.days)) {
      days.set(day, (days.get(day) || 0) + seconds);
    }
    for (const [id, track] of Object.entries(session.tracks)) {
      if (!tracks.has(id)) tracks.set(id, { ...track, id, seconds: 0, plays: 0 });
      const item = tracks.get(id);
      item.seconds += track.seconds;
      item.plays += track.plays;
      item.last_played = Math.max(item.last_played || 0, track.last_played || session.started);
      if (track.artist) artists.set(track.artist, (artists.get(track.artist) || 0) + track.seconds);
      const channel = id.split(":")[0];
      if (id.includes(":")) sources.set(channel, (sources.get(channel) || 0) + track.seconds);
    }
  }
  const today = new Date();
  const streakDay = new Date(today);
  if (!days.get(dayKey(streakDay))) streakDay.setDate(streakDay.getDate() - 1);
  let streak = 0;
  while (days.get(dayKey(streakDay))) {
    streak++;
    streakDay.setDate(streakDay.getDate() - 1);
  }
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
    return { date, seconds: days.get(dayKey(date)) || 0 };
  });
  return { tracks, artists, sources, total, streak, week };
}


function expandableRow(label, content, attributes = "") {
  return `<li class="expand-row" ${attributes}>
    <button class="expand-trigger" type="button" aria-expanded="false">${label}</button>
    <div class="expand-panel" inert><div class="expand-body"><div>${content}</div></div></div>
  </li>`;
}

function setExpanded(row, expanded) {
  const button = row.firstElementChild;
  if (expanded === (button.getAttribute("aria-expanded") === "true")) return;
  button.setAttribute("aria-expanded", expanded);
  button.nextElementSibling.inert = !expanded;
  if (expanded) row.dispatchEvent(new Event("expand-row", { bubbles: true }));
}

document.addEventListener("click", ({ target }) => {
  const button = target.closest(".expand-trigger");
  if (button) setExpanded(button.parentElement, button.getAttribute("aria-expanded") === "false");
});
