const $ = (selector) => document.querySelector(selector);
const adminPage = $(".admin-page");
const adminStatus = "#admin-status";
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
let channels = [];
let loading = false;
let inviteChannel;

const number = (value) => Number(value || 0).toLocaleString();
const measure = (value, units, base) => {
  let index = 0;
  while (value >= base && index < units.length - 1) {
    value /= base;
    index++;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: index ? 1 : 0 })} ${units[index]}`;
};
const hours = (seconds) => seconds >= 3600
  ? `${(seconds / 3600).toLocaleString(undefined, { maximumFractionDigits: 1 })} hrs`
  : seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds)} sec`;
const bytes = (size) => measure(size, ["B", "KB", "MB", "GB", "TB"], 1000);
const channelName = (channel) => channel.name || (channel.invite_only ? "Private Telegram channel" : `@${channel.id}`);
const metric = (label, value) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
const libraryStats = (entry) => `${number(entry.tracks)} ${entry.tracks === 1 ? "track" : "tracks"} / ${hours(entry.seconds)} / ${bytes(entry.bytes)}`;

function adminChannelForm(channel, users) {
  const { id = "", title = "", status = "approved", tier = "normal", visibility = "public", owner_id: owner = null,
    invite_only: inviteOnly, telegram_invite: invite } = channel;
  const options = (name, values, current) => `<label>${name[0].toUpperCase() + name.slice(1)}<select name="${name}">${values.map((value) =>
    `<option value="${value}" ${value === current ? "selected" : ""}>${value[0].toUpperCase() + value.slice(1)}</option>`).join("")}</select></label>`;
  return `<form class="fields admin-fields" data-admin-channel="${id}">
    ${id ? "" : '<label>Public Telegram username or link<input name="channel" required maxlength="130"></label>'}
    <label>Title override<input name="title" value="${esc(title)}" maxlength="100"></label>
    <label>Owner<select name="owner_id" ${inviteOnly ? "required" : ""}>${inviteOnly ? "" : '<option value="">Site-owned</option>'}${users.map((user) =>
      `<option value="${user.id}" ${user.id === owner ? "selected" : ""}>@${user.username}</option>`).join("")}</select></label>
    ${inviteOnly ? `<p>Music is ${visibility} on TTV Music. The owner controls who can listen. The sync account must already be a channel member.
      ${invite ? `<a href="https://t.me/+${encodeURIComponent(invite)}" target="_blank" rel="noopener noreferrer">Open Telegram invite</a>` : ""}</p>`
      : options("visibility", ["public", "private"], visibility)}
    ${options("status", ["pending", "approved", "rejected"], status)}
    ${options("tier", ["normal", "featured"], tier)}
    <div class="collection-actions">${submit(id ? "Save channel" : "Add channel")}
      ${id && !owner && status === "approved" ? `<button type="button" class="btn" data-manage-invite="${id}" aria-haspopup="dialog" aria-controls="channel-invite-dialog">Invite link</button>` : ""}
      ${id ? `<button type="button" class="btn" data-admin-remove-channel="${id}">Remove</button>` : ""}</div></form>`;
}

function renderCheck(details, check) {
  const button = details.querySelector("[data-admin-check]");
  const result = details.querySelector(".data-check-result");
  const queued = check?.status === "queued";
  button.disabled = queued;
  button.textContent = queued ? "Checking…" : check ? "Check again" : "Check data";
  result.classList.toggle("form-error", check?.status === "failed");
  if (!check) result.textContent = "";
  else if (queued) result.textContent = check.tracks ? `Scanning Telegram · ${number(check.tracks)} tracks counted`
    : "Queued for the Telegram collector…";
  else if (check.status === "failed") result.textContent = check.error;
  else result.textContent = `${libraryStats(check)} · Checked ${stamp.format(new Date(check.updated_at))}${check.missing_duration
    ? ` · Duration unavailable for ${number(check.missing_duration)} tracks` : ""}`;
}

function filterDashboard() {
  for (const kind of ["channel", "user"]) {
    const query = $(`#admin-${kind}-search`).value.trim().toLowerCase();
    for (const row of adminPage.querySelectorAll(`[data-admin-${kind}-row]`)) {
      row.hidden = !row.dataset.search.toLowerCase().includes(query);
    }
  }
}

async function renderAdmin(message = "") {
  if (loading) return;
  loading = true;
  $("#admin-refresh").disabled = true;
  setStatus(adminStatus, "Loading users and channels…");
  try {
    const result = await requestApi("/admin");
    const { users } = result;
    channels = result.channels;
    const opened = new Set([...adminPage.querySelectorAll("details[open]")].map((row) => row.id));
    const names = new Map(users.map((user) => [user.id, `@${user.username}`]));
    const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);
    $("#admin-overview").innerHTML = [
      metric("Users", number(users.length)),
      metric("Active site time", hours(sum(users, "active_seconds"))),
      metric("Listening time", hours(sum(users, "listening_seconds"))),
      metric("Channels awaiting review", number(channels.filter((channel) => channel.status === "pending").length)),
      metric("Tracks ready", number(sum(channels, "ready"))),
    ].join("");
    $("#admin-channels").innerHTML = `<details id="admin-add"><summary>Add a channel</summary>${adminChannelForm({}, users)}</details>`
      + channels.map((channel) => {
        const name = channelName(channel);
        const owner = names.get(channel.owner_id) || "Site-owned";
        const requester = names.get(channel.requested_by);
        const state = channel.status === "pending" ? "Awaiting review" : channel.status;
        return `<details data-admin-channel-row id="admin-channel-${channel.id}" data-search="${esc([name, owner, requester, state].join(" "))}">
          <summary><strong dir="auto">${esc(name)}</strong><small>${state} · ${esc(owner)} · ${number(channel.followers)} followers</small></summary>
          <div class="admin-check"><button type="button" class="btn" data-admin-check="${channel.id}">Check data</button>
            <p class="data-check-result" role="status"></p></div>
          <dl class="admin-metrics">
            ${metric("Imported library", libraryStats(channel))}
            ${metric("Audio ready", `${number(channel.ready)} / ${number(channel.tracks)}${channel.scanning ? " · Scanning" : ""}`)}
            ${metric("Listening time", hours(channel.listening_seconds))}
            ${metric("Track likes", number(channel.likes))}
            ${requester ? metric("Requested by", requester) : ""}
          </dl>
          ${adminChannelForm(channel, users)}</details>`;
      }).join("");
    $("#admin-users").innerHTML = users.map((user) => `<details data-admin-user-row id="admin-user-${user.id}" data-search="${esc(user.username + " " + user.display_name)}">
      <summary><strong>@${user.username}${user.is_admin ? " · Admin" : ""}</strong><small>${hours(user.listening_seconds)} listened · ${hours(user.active_seconds)} active on site</small></summary>
      <dl class="admin-metrics">
        ${metric("Last active on site", user.last_active_at ? stamp.format(new Date(user.last_active_at)) : "No recorded activity")}
        ${metric("Joined", stamp.format(new Date(user.created_at)))}
        ${metric("Listening sessions", number(user.sessions))}
        ${metric("Channels owned", number(user.channels))}
        ${metric("Total channel followers", number(user.followers))}
        ${metric("Channels followed", number(user.follows))}
        ${metric("Track likes", number(user.likes))}
      </dl>
      <form class="fields" data-admin-user="${user.id}"><label>Display name<input name="display_name" value="${esc(user.display_name)}" maxlength="60"></label>
        <div class="collection-actions">${submit("Save user")}${user.is_admin ? "" : `<button type="button" class="btn" data-admin-remove-user="${user.id}">Delete user and channels</button>`}</div></form></details>`).join("");
    for (const channel of channels) renderCheck($(`#admin-channel-${channel.id}`), channel.data_check);
    for (const row of adminPage.querySelectorAll("details")) row.open = opened.has(row.id);
    filterDashboard();
    setStatus(adminStatus, message);
  } catch (error) {
    formError(adminStatus, error.message);
  } finally {
    loading = false;
    $("#admin-refresh").disabled = false;
  }
}

adminPage.onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  const fields = Object.fromEntries(new FormData(form));
  const button = event.submitter || form.querySelector("[type=submit]");
  button.disabled = true;
  try {
    if (form.id === "admin-login") {
      await requestApi("/account/login", "POST", fields);
      try { localStorage.setItem("tw_account_changed", JSON.stringify(Date.now())); } catch {}
      location.reload();
      return;
    }
    if (form.dataset.adminUser) {
      await requestApi(`/admin/users/${form.dataset.adminUser}`, "PUT", fields);
    } else {
      const id = form.dataset.adminChannel || parseChannel(fields.channel).id;
      delete fields.channel;
      await requestApi(`/admin/channels/${id}`, form.dataset.adminChannel ? "PATCH" : "POST", { ...fields, owner_id: fields.owner_id || null });
    }
    await renderAdmin("Changes saved.");
  } catch (error) {
    formError(adminStatus, error.message);
  } finally {
    button.disabled = false;
  }
};

adminPage.onclick = async ({ target }) => {
  const button = target.closest("[data-admin-remove-channel], [data-admin-remove-user], [data-manage-invite], [data-admin-check]");
  if (!button) return;
  const { adminRemoveChannel: channel, adminRemoveUser: user, manageInvite, adminCheck } = button.dataset;
  if (manageInvite) {
    inviteChannel = channels.find((item) => item.id === manageInvite);
    $("#admin-invite-result").hidden = true;
    setStatus("#admin-invite-status", channelName(inviteChannel));
    updateInviteButtons();
    $("#admin-invite").showModal();
    return;
  }
  if (!adminCheck && !confirm(channel ? `Permanently remove ${channelName(channels.find((item) => item.id === channel))}?`
    : "Permanently delete this user and their channels?")) return;
  button.disabled = true;
  try {
    if (adminCheck) {
      const check = await requestApi(`/admin/channels/${adminCheck}/check`, "POST");
      renderCheck($(`#admin-channel-${adminCheck}`), check);
    } else {
      await requestApi(`/admin/${channel ? "channels/" + channel : "users/" + user}`, "DELETE");
      await renderAdmin(channel ? "Channel removed." : "User and owned channels deleted.");
    }
  } catch (error) {
    button.disabled = false;
    formError(adminStatus, error.message);
  }
};

function updateInviteButtons() {
  const active = inviteChannel.follow_invite_active;
  $("#admin-create-invite").textContent = active ? "Replace invite link" : "Create invite link";
  $("#admin-revoke-invite").hidden = !active;
}

async function changeInvite(method) {
  const channel = inviteChannel;
  const create = $("#admin-create-invite"), revoke = $("#admin-revoke-invite");
  create.disabled = revoke.disabled = true;
  try {
    const { token } = await requestApi(`/channels/${channel.id}/invite`, method);
    channel.follow_invite_active = Boolean(token);
    if (inviteChannel !== channel) return;
    $("#admin-invite-result").hidden = !token;
    $("#admin-invite-url").value = token ? new URL(`/#invite/${token}`, location.origin).href : "";
    setStatus("#admin-invite-status", token ? "Copy this link before closing." : "Invite link disabled.");
    updateInviteButtons();
    if (token) $("#admin-invite-url").select();
  } catch (error) {
    formError("#admin-invite-status", error.message);
  } finally {
    create.disabled = revoke.disabled = false;
  }
}

$("#admin-create-invite").onclick = () => changeInvite("POST");
$("#admin-revoke-invite").onclick = () => changeInvite("DELETE");
$("#admin-copy-invite").onclick = () => copyLink($("#admin-invite-url"), $("#admin-invite-status"));
$("#admin-channel-search").oninput = $("#admin-user-search").oninput = filterDashboard;
$("#admin-refresh").onclick = () => renderAdmin();
$("#admin-logout").onclick = async () => {
  try {
    await requestApi("/account/logout", "POST");
    try { localStorage.setItem("tw_account_changed", JSON.stringify(Date.now())); } catch {}
    location.reload();
  } catch (error) {
    formError(adminStatus, error.message);
  }
};

const view = document.body.dataset.view;
if (view === "ready") {
  $("#admin-panel").hidden = $("#admin-actions").hidden = false;
  void renderAdmin();
  let checking = false;
  setInterval(async () => {
    if (checking || document.hidden) return;
    checking = true;
    try {
      await Promise.all([...adminPage.querySelectorAll("[data-admin-check]:disabled")].map(async (button) => {
        const id = button.dataset.adminCheck;
        try {
          const check = await requestApi(`/admin/channels/${id}/check`, "GET", undefined, { poll: true });
          if (button.isConnected) renderCheck(button.closest("details"), check);
        } catch { /* Retry on the next poll. */ }
      }));
    } finally {
      checking = false;
    }
  }, 5000);
} else {
  $("#admin-login").hidden = view !== "guest";
  $("#admin-actions").hidden = view !== "denied";
  $("#admin-refresh").hidden = view !== "ready";
  setStatus(adminStatus, { guest: "Sign in with an administrator account.", denied: "Administrator access is required.",
    unavailable: "The account database is unavailable." }[view]);
}
