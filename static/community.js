/* ---------- account and channel controls ---------- */
let ownedChannels = [];
let accountLoaded = !CFG.accounts;
let accountMode = "login";
let authReadVersion = 0;
let notificationChannels = new Set();
let preferenceRevision = 0;
let ownedFollowerCount = 0;

function communityApi(path, method = "GET", body, keepalive = false, poll = false) {
  return requestApi(path, method, body, { listener: account?.id, keepalive, poll });
}

function applyGuestFollows() {
  // Old guest selections become the default follows on first use.
  if (guestFollows === null) {
    const previous = LS.get("channels", null);
    const defaults = previous ?? (CFG.accounts ? [] : [...channels.keys()]);
    follows = new Map(defaults.map((id) => [id, true]));
  } else {
    follows = new Map(guestFollows);
    if (CFG.accounts && !usingSavedList && lastTrackList !== undefined) {
      for (const id of follows.keys()) if (!channels.has(id)) follows.delete(id);
      if (follows.size !== guestFollows.length) saveGuestFollows();
    }
  }
}

function saveGuestFollows() {
  guestFollows = [...follows];
  LS.set("follows", guestFollows);
}

function applyAccount(data, followVersion, blacklistVersion, notificationVersion, likeVersion) {
  const reconnecting = !account && offlineListener && offlineListener === data.user?.id;
  const changed = data.user?.id !== (account?.id ?? offlineListener ?? undefined);
  if (reconnecting) switchListening(data.user);
  if (changed) {
    deviceSync.disconnect();
    clearPlayer();
    if (account || usingSavedList) navigator.serviceWorker?.controller?.postMessage({ type: "clear-cache" });
    T = [];
    trackIndex.clear();
    playlists.clear();
    lastTrackList = undefined;
    loadError = "";
    missingChannels = [];
    channels.clear();
    channelInfo.clear();
    switchListening(data.user);
    channelSelections.clear();
    playlistFilters.clear();
    if (channelInviteDialog.open) channelInviteDialog.close();
    if (followersDialog.open) followersDialog.close();
    if (unfollowDialog.open) unfollowDialog.close("cancel");
  }
  offlineListener = null;
  account = data.user;
  deviceSync.connect();
  accountLoaded = true;
  ownedChannels = data.channels || [];
  ownedFollowerCount = data.total_followers || 0;
  if (changed || notificationVersion === preferenceRevision) {
    notificationChannels = new Set(data.notification_channels || []);
  }
  if (changed || blacklistVersion === blacklistRevision) {
    loadBlacklist(account ? data.blacklist || [] : LS.get("blacklist", []));
  }
  if (account) {
    if (changed || followVersion === followRevision) {
      follows = new Map(data.follows.map(({ channel_id, selected }) => [channel_id, selected]));
    }
    if (changed || likeVersion === likeRevision) favs = new Set(data.favorites);
  } else {
    applyGuestFollows();
    favs = new Set(LS.get("favs", []));
  }
  $("#notifications-nav").hidden = !account;
  if (changed || reconnecting) {
    feedFollows = undefined;
    inbox = null;
    inboxRequest = null;
    inboxError = "";
    if (account && guestAccountDialog.open) guestAccountDialog.close();
    if (account) {
      activeSince = lastInteraction = performance.now();
      void refreshNotifications();
    }
    renderNotifications();
  }
  updateProfileIdentity();
  showChannelOptions();
  updateChannelLinks();
  favUI();
  render();
  renderSharedTrack();
  renderExplore();
  if (!$("#page-invite").hidden) renderInvite();
  if (!$("#page-profile").hidden) renderProfile();
  if (changed && !$("#page-profile").hidden) void refreshHistory();
}

async function refreshAccount(signal) {
  const version = ++authReadVersion;
  const followVersion = followRevision;
  const blacklistVersion = blacklistRevision;
  const notificationVersion = preferenceRevision;
  const likeVersion = likeRevision;
  const data = await requestApi("/account", "GET", undefined, { listener: account?.id, signal });
  if (version === authReadVersion) applyAccount(data, followVersion, blacklistVersion, notificationVersion, likeVersion);
}

async function refreshHistory() {
  const listener = account?.id;
  if (!listener) return;
  try {
    const history = await communityApi("/listening");
    if (account?.id !== listener) return;
    accountHistory = history;
    renderProfile();
    updateProfileIdentity();
  } catch (error) {
    if (account?.id === listener) $("#profile-storage").textContent = error.message;
  }
}

$("#profile-photo").onerror = ({ target }) => { target.hidden = true; };

function updateProfileIdentity() {
  const name = account?.display_name || account?.username || "Guest profile";
  $("#profile-title").textContent = name;
  $("#profile-initial span").textContent = ([...name][0] || "G").toUpperCase();
  const photo = $("#profile-photo");
  const source = account?.avatar_revision && `/api/account/avatar?v=${account.avatar_revision}`;
  if (source && photo.getAttribute("src") !== source) {
    photo.hidden = false;
    photo.src = source;
  } else if (!source) {
    photo.hidden = true;
    photo.removeAttribute("src");
  }
  $("#profile-identity").textContent = account ? `@${account.username}` : "Listening on this device";
  $("#profile-storage").textContent = account
    ? `Synced to your account${accountHistory.length === 200 ? " · latest 200 sessions" : ""}.`
    : "Your activity stays in this browser.";
  updateProfileFollowers();
  const accountTab = $('[data-setting="account"]');
  if (!account && accountTab.getAttribute("aria-pressed") === "true") selectSettings("appearance");
  accountTab.hidden = !account;
}

function updateProfileFollowers() {
  const total = $("#profile-followers");
  total.hidden = !account;
  const count = ownedChannels.reduce((value, channel) => value + (channelInfo.get(channel.id)?.follower_count
    ?? channel.follower_count ?? 0), 0);
  const followers = lastTrackList === undefined ? ownedFollowerCount : count;
  total.textContent = `${followers.toLocaleString()} total channel ${followers === 1 ? "follower" : "followers"}`;
}

let topPlays, topLoading = false;
async function loadTop() {
  if (!navigator.onLine || topLoading || !CFG.accounts) return;
  topLoading = true;
  try {
    topPlays = await communityApi("/top");
  } catch {
    topPlays = [];
  } finally {
    topLoading = false;
    renderExplore();
  }
}

const channelTitle = (item) => item.title || channelIdentity(item);
let feedLimit = 12, feedOrder = [], feedFollows;

// Keep each channel and playlist recognisable even without artwork.
function artworkHue(id) {
  let hue = 0;
  for (const char of id) hue = (hue * 31 + char.codePointAt(0)) % 360;
  return (hue * 137) % 360;
}

function avatar(item, size = "") {
  const photo = item.avatar ? `${mediaBase}/avatar?channel=${encodeURIComponent(item.id)}&v=${item.avatar}` : "";
  const initial = ([...channelTitle(item).replace(/^@/, "")][0] || "?").toUpperCase();
  return `<span class="avatar ${size}" style="--hue:${artworkHue(item.id)}" aria-hidden="true"><b>${esc(initial)}</b>${photo ? `<img loading="lazy" decoding="async" src="${photo}" alt="" onerror="this.remove()">` : ""}</span>`;
}

let weeklyPlays, weeklyChecked = 0;
async function refreshHomeWeek() {
  if (!navigator.onLine || !CFG.accounts || Date.now() - weeklyChecked < 300000) return;
  weeklyChecked = Date.now();
  try {
    weeklyPlays = await communityApi("/top?period=week");
  } catch {
    weeklyPlays ??= null;
  }
  renderHome();
}

function homeTracks(items, empty, shelf = false) {
  if (!items.length) return `<p class="home-empty">${empty}</p>`;
  return `<ul class="home-tracks${shelf ? " home-shelf" : ""}">${items.map(({ track, plays }) => `<li>
    <button class="home-track" type="button" data-home-play="${esc(track.id)}" aria-label="${esc(trackActionLabel(track))}">
      ${thumbnail(track, true)}<span class="home-track-text"><strong dir="auto">${esc(track.title)}</strong>
      <small dir="auto">${esc(plays === undefined ? track.artist || channelName(track.channel)
        : `${plays.toLocaleString()} ${plays === 1 ? "play" : "plays"}`)}</small></span>${shelf ? "" : ic("play")}
    </button></li>`).join("")}</ul>`;
}

function renderHome() {
  if ($("#page-home").hidden) return;
  const loaded = lastTrackList !== undefined;
  const pending = catalogPending();
  setStatus("#home-status", loadError || (loaded ? "" : "Loading music…"), !!loadError);
  $("#home-status").classList.toggle("loading-status", pending);
  $("#home-retry").hidden = !loadError;
  for (const section of $$(".home-page .home-section")) section.hidden = !loaded;
  const libraryLoading = $("#home-library-loading");
  libraryLoading.hidden = !pending;
  $("#home-library").hidden = !loaded;
  const librarySection = libraryLoading.closest("section");
  librarySection.hidden = !loaded && !pending;
  librarySection.setAttribute("aria-busy", String(pending));
  $("#home-week-section").hidden = !loaded || usingSavedList || !CFG.accounts;
  if (!loaded) return;

  const selected = new Set(activeChannels());
  const visibleTracks = T.filter((track) => !isBlacklisted(track));
  const library = usingSavedList ? visibleTracks : visibleTracks.filter((track) => selected.has(track.channel));
  $("#home-library-title").textContent = usingSavedList ? "Saved offline" : "Your library";
  const items = (tracks) => tracks.map((track) => ({ track }));
  $("#home-library").innerHTML = homeTracks(items(library.slice(0, 6)), usingSavedList ? "No saved music yet. Play a track online to save it here." : "Follow a channel to build your library.");

  const featured = ["genre", "decade", "mix", "artist"].map(kind =>
    [...playlists.values()].find(group => group.kind === kind)).filter(Boolean);
  for (const group of playlists.values()) {
    if (featured.length >= 4) break;
    if (!featured.includes(group)) featured.push(group);
  }
  $("#home-playlists-section").hidden = !featured.length;
  $("#home-playlists").innerHTML = playlistLinks(featured);

  const publicChannels = [...channelInfo.values()].filter((item) => item.visibility !== "private");
  const previews = new Map(publicChannels.map((item) => [item.id, []]));
  for (const track of visibleTracks) {
    const preview = previews.get(track.channel);
    if (preview && preview.length < 3) preview.push(track);
  }
  const shown = publicChannels.sort((a, b) => (previews.get(b.id)[0]?.date || "").localeCompare(previews.get(a.id)[0]?.date || "")
    || channelTitle(a).localeCompare(channelTitle(b))).slice(0, 4);
  $("#home-channels").innerHTML = shown.length ? `<ul class="home-channels">${shown.map((item) => `<li>
    <a class="home-channel" href="#explore/${item.id}">
      <span class="home-channel-head">${avatar(item)}<strong dir="auto">${esc(channelTitle(item))}</strong>${ic("forward")}</span>
      ${previews.get(item.id).length ? `<ul>${previews.get(item.id).map((track) => `<li>${thumbnail(track)}<span dir="auto">${esc(track.title)}</span></li>`).join("")}</ul>`
        : '<p class="home-empty">No tracks yet.</p>'}
    </a></li>`).join("")}</ul>` : '<p class="home-empty">No public channels yet.</p>';

  const today = dayKey(new Date());
  const fresh = visibleTracks.filter((track) => previews.has(track.channel) && dayKey(new Date(track.date)) === today);
  $("#home-today").innerHTML = homeTracks(items(fresh.slice(0, 4)), "No new public tracks today.", true);
  if (CFG.accounts) {
    if (!usingSavedList && weeklyPlays === undefined) void refreshHomeWeek();
    const popular = (weeklyPlays || []).flatMap(({ key, plays }) => {
      const track = playable(key);
      return track && previews.has(track.channel) ? [{ track, plays }] : [];
    }).slice(0, 4);
    const week = $("#home-week");
    const waiting = weeklyPlays === undefined && navigator.onLine;
    week.setAttribute("aria-busy", String(waiting));
    week.innerHTML = waiting ? `<p class="loading-status" role="status">Loading weekly plays…</p>
      <ul class="home-tracks home-shelf" aria-hidden="true">${`<li class="home-track">${skeletonArt}${skeletonCopy}</li>`.repeat(2)}</ul>`
      : homeTracks(popular, weeklyPlays == null ? "Weekly plays are unavailable right now." : "No public plays recorded this week.", true);
  }
}

$("#page-home").onclick = ({ target }) => {
  const button = target.closest("[data-home-play]");
  if (!button) return;
  const id = button.dataset.homePlay;
  if (isActiveTrack(id)) return openFullPlayer(button);
  playlistChannel = null;
  playlistTracks = [...button.closest(".home-tracks").querySelectorAll("[data-home-play]")].map((item) => item.dataset.homePlay);
  play(id);
};

function followButton(item) {
  const { id } = item;
  const on = follows.has(id);
  return `<button class="follow-btn" type="button" data-follow="${id}" aria-pressed="${on}" aria-label="${on ? "Unfollow" : "Follow"} ${esc(channelTitle(item))}">${on ? "Unfollow" : "Follow"}</button>`;
}

function followerLabel(channel, separator = " · ") {
  const count = channel.follower_count;
  return count === undefined ? "" : `${separator}${count.toLocaleString()} ${count === 1 ? "follower" : "followers"}`;
}

function notificationButton(channel) {
  if (!account || !follows.has(channel.id)) return "";
  const enabled = notificationChannels.has(channel.id);
  return `<button class="btn channel-notify" type="button" data-notify="${channel.id}" aria-pressed="${enabled}" aria-label="Notifications for ${esc(channelTitle(channel))}">${ic("bell")}<span>${enabled ? "Notifications on" : "Notify me"}</span></button>`;
}

function trackRow(track, withSource = true) {
  const item = channelInfo.get(track.channel) || { id: track.channel };
  const liked = favs.has(track.id);
  return `<li data-id="${esc(track.id)}" class="track-grid${track.id === cur ? " cur" : ""}">
    <button class="track-play" type="button" data-feed-play="${esc(track.id)}" aria-label="${esc(trackActionLabel(track))}">${thumbnail(track, true)}${trackTitle(track)}</button>
    <span class="track-source"><span dir="auto">${esc(track.artist || "Unknown artist")}</span>
      ${!withSource ? "" : `<span><a dir="auto" href="#explore/${item.id}">${esc(item.invite_only ? channelTitle(item) : channelIdentity(item))}</a><i class="sep"> · </i>${followButton(item)}</span>`}</span>
    <span class="track-time">${durationLabel(durationOf(track))}</span>
    <button class="mini track-like" type="button" data-feed-fav="${esc(track.id)}" aria-label="${likeLabel(track, liked)}" aria-pressed="${liked}">${likeContent(track, liked)}</button>
    <button class="mini" type="button" data-feed-more="${esc(track.id)}" aria-label="More actions for ${esc(track.title)}" aria-haspopup="dialog" aria-controls="track-menu">${ic("more")}</button>
  </li>`;
}

function markExplore() {
  for (const row of $$("#explore-content li[data-id]")) row.classList.toggle("cur", row.dataset.id === cur);
}

const playlistSearch = $("#playlist-q");
const playlistSort = $("#playlist-sort");
const playlistLiked = $("#playlist-liked");
playlistSort.innerHTML = $("#sort").innerHTML;

function changePlaylistFilters() {
  const id = $("#explore-list")?.dataset.playlist;
  if (!id) return;
  playlistFilters.set(id, {
    query: playlistSearch.value, sort: playlistSort.value,
    favOnly: playlistLiked.getAttribute("aria-pressed") === "true",
  });
  if (playlistChannel === id) {
    nextPick = null;
    renderNext();
  }
  renderPlaylist(playlists.get(id) || channelInfo.get(id), true);
  if ($("#play-mix")) $("#play-mix").disabled = !$("#explore-list .track-play");
}
playlistSearch.oninput = changePlaylistFilters;
playlistSort.onchange = changePlaylistFilters;
playlistLiked.onclick = () => {
  playlistLiked.setAttribute("aria-pressed", playlistLiked.getAttribute("aria-pressed") !== "true");
  changePlaylistFilters();
};

function openPlaylist(playlist) {
  const filters = playlistFilters.get(playlist.id);
  playlistSearch.value = filters?.query || "";
  playlistSort.value = filters?.sort || "new";
  playlistLiked.setAttribute("aria-pressed", Boolean(filters?.favOnly));
  return renderPlaylist(playlist);
}

const exploreTracksMore = $("#explore-tracks-more");
function renderPlaylist(channel, reset = false) {
  const mix = playlists.has(channel.id);
  const available = channelTracks(channel.id);
  const filters = playlistFilters.get(channel.id);
  const tracks = filterTracks(available, filters);
  let status = loadError || (lastTrackList === undefined ? "Loading tracks…" : "");
  if (!status && missingChannels.includes(channel.id)) status = "This playlist is waiting for a successful sync.";
  if (!status && !tracks.length) status = available.length ? "No tracks match." : "There are no tracks in this playlist yet.";
  if (!status && available.length !== tracks.length) status = `${tracks.length} of ${available.length} tracks`;
  const previous = $("#explore-list");
  const visible = !reset && previous?.dataset.playlist === channel.id
    ? Math.max(trackBatchSize, previous.children.length) : trackBatchSize;
  $("#explore-content").innerHTML = `
    <div class="track-head track-grid" aria-hidden="true" ${tracks.length ? "" : "hidden"}><span>Title</span><span>${mix ? "Artist / Channel" : "Artist"}</span><span>Time</span></div>
    <ul id="explore-list" data-playlist="${esc(channel.id)}" ${mix ? "" : "data-channel"} aria-label="Playlist tracks"></ul>`;
  showTrackBatches($("#explore-list"), exploreTracksMore, tracks, visible, mix);
  setStatus("#explore-status", status);
  return available.length;
}

const playlistKinds = { artist: "Artist", genre: "Genre", decade: "Decade", mix: "Version" };

function playlistLinks(groups) {
  const covers = new Set();
  return `<ul class="mix-list">${groups.map(group => {
    const art = group.tracks.find(track => track.cover && !isBlacklisted(track) && !covers.has(track.id))
      || group.tracks.find(track => !isBlacklisted(track));
    if (art) covers.add(art.id);
    return `<li><a href="#explore/~playlists/${esc(group.id)}">
      <span class="mix-art" style="--hue:${artworkHue(group.id)}" aria-hidden="true">${art ? thumbnail(art) : ic("playlist")}</span>
      <span><strong dir="auto">${esc(group.name)}</strong><small>${playlistKinds[group.kind]} · ${group.tracks.length} tracks</small></span>
    </a></li>`;
  }).join("")}</ul>`;
}

const playlistPageSize = 24;
let playlistLimit = playlistPageSize;
function renderPlaylists() {
  if (catalogPending()) return renderExploreLoading("Loading playlists…", "mix-list");
  const query = $("#mix-q").value.trim().toLowerCase();
  const kind = $("#mix-kind").value;
  const matches = [...playlists.values()].filter(group =>
    (!kind || group.kind === kind) && group.name.toLowerCase().includes(query));
  $("#explore-count").textContent = `${matches.length} ${matches.length === 1 ? "playlist" : "playlists"}`;
  $("#explore-content").innerHTML = playlistLinks(matches.slice(0, playlistLimit)) +
    (matches.length > playlistLimit ? '<button type="button" class="btn feed-more" data-more-playlists>Show more playlists</button>' : "");
  setStatus("#explore-status", loadError || (lastTrackList === undefined ? "Loading playlists…" :
    matches.length ? "" : usingSavedList ? "No matching playlists in saved music." : "No matching playlists."));
}

function renderExploreLoading(message, layout) {
  const content = $("#explore-content");
  content.setAttribute("aria-busy", "true");
  content.innerHTML = `<ul class="${layout}" aria-hidden="true">${trackSkeletons(6)}</ul>`;
  $("#explore-status").classList.add("loading-status");
  setStatus("#explore-status", message);
}
$("#mix-q").oninput = $("#mix-kind").onchange = () => {
  playlistLimit = playlistPageSize;
  renderPlaylists();
};

function renderExplore() {
  if ($("#page-explore").hidden) return;
  const [, requested, mixId] = location.hash.split("/");
  const mixes = requested === "~playlists";
  const mix = mixes && playlists.get(mixId);
  $("#mix-tools").hidden = !mixes || !!mixId;
  const tab = requested === "~channels" ? "channels" : "feed";
  const channel = requested && tab === "feed" && channelInfo.get(requested);
  const publicChannels = [...channelInfo.values()].filter((item) => item.visibility !== "private")
    .sort((a, b) => (b.tier === "featured") - (a.tier === "featured") || channelTitle(a).localeCompare(channelTitle(b)));
  const publicIds = new Set(publicChannels.map((item) => item.id));
  const content = $("#explore-content");
  exploreTracksMore.hidden = true;
  exploreTracksMore.onclick = null;
  trackBatchObserver?.unobserve(exploreTracksMore);
  content.setAttribute("aria-busy", "false");
  $("#explore-status").classList.remove("loading-status");
  const loaded = lastTrackList !== undefined;
  const sub = mixes ? Boolean(mixId) : Boolean(requested && tab === "feed");
  let status = loadError || (loaded ? "" : "Loading channels…");
  $("#explore-back").hidden = !sub;
  $("#playlist-tools").hidden = $("#channel-summary").hidden = $("#channel-avatar").hidden = !channel;
  $("#channel-handle").textContent = channel && !channel.invite_only && channelTitle(channel) !== channelIdentity(channel) ? channelIdentity(channel) : "";
  $("#channel-avatar").innerHTML = channel ? avatar(channel, "lg") : "";
  $("#channel-summary").replaceChildren();
  $("#page-explore .home-links").hidden = sub;
  const countLabel = $("#explore-count");
  countLabel.textContent = "";
  $("#explore-search").hidden = tab !== "channels";
  $("#explore-title").textContent = channel ? channelTitle(channel) : sub || tab === "channels" ? "Discover" : "For You";
  if (mixes) {
    $("#page-explore .home-links").hidden = true;
    $("#explore-title").textContent = mix ? mix.name : "Playlists";
    if (!mixId) return renderPlaylists();
    if (catalogPending()) return renderExploreLoading("Loading playlist…", "track-skeleton-list");
    if (!mix) {
      content.replaceChildren();
      return setStatus("#explore-status", status || "This playlist is unavailable.");
    }
    $("#channel-summary").hidden = $("#playlist-tools").hidden = false;
    const total = openPlaylist(mix);
    countLabel.textContent = `${playlistKinds[mix.kind]} · ${total} tracks`;
    $("#channel-summary").innerHTML = `<button class="btn primary" type="button" id="play-mix">${ic("play")}Play playlist</button>`;
    const playButton = $("#play-mix");
    playButton.disabled = !$("#explore-list .track-play");
    playButton.onclick = () => {
      playlistChannel = mix.id;
      playlistTracks = null;
      play(queuedChannelTracks()[0]?.id);
    };
    return;
  }
  if (!sub && tab === "feed" && !usingSavedList && !loadError && CFG.accounts && topPlays === undefined) void loadTop();
  if (catalogPending()) {
    return renderExploreLoading(sub ? "Loading playlist…" : tab === "channels" ? "Loading channels…" : "Loading recommendations…",
      tab === "channels" ? "collection-list results channel-skeleton-list" : "track-skeleton-list");
  }

  if (sub) {
    if (!channel) {
      content.replaceChildren();
      return setStatus("#explore-status", status || "This playlist is unavailable.");
    }
    const count = openPlaylist(channel);
    $("#channel-summary").innerHTML = `<div class="channel-hero">
      <small>${channel.visibility === "private" ? "Private" : "Public"} · ${count} ${count === 1 ? "track" : "tracks"}${channel.can_view_followers ? ` · <button type="button" class="followers-link" data-followers="${channel.id}" aria-haspopup="dialog">${followerLabel(channel, "")}</button>` : followerLabel(channel)}${channel.tier === "featured" ? " · Featured" : ""}</small>
      <span class="channel-hero-actions">${followButton(channel)}${notificationButton(channel)}
      ${channel.archive ? `<a class="text-link" href="${mediaBase}/download-all?channel=${channel.id}" download aria-label="Download ZIP">${ic("dl")}<span>Download ZIP</span></a>` : ""}</span>
    </div>`;
    return;
  }

  if (tab === "channels") {
    const query = $("#explore-q").value.trim().toLowerCase().replace(/^@/, "");
    const matches = publicChannels.filter((item) => !query || `${item.title} ${item.id}`.toLowerCase().includes(query));
    if (loaded) countLabel.textContent = `${matches.length} ${matches.length === 1 ? "channel" : "channels"}`;
    const counts = new Map();
    for (const track of T) if (!isBlacklisted(track)) counts.set(track.channel, (counts.get(track.channel) || 0) + 1);
    content.innerHTML = `<ul class="collection-list results" aria-label="Channels">${matches.map((item) => {
      const count = counts.get(item.id) || 0;
      return `<li><a class="collection-main" href="#explore/${item.id}">${avatar(item, "lg")}
        <span class="result-info"><strong dir="auto">${esc(channelTitle(item))}</strong>${item.tier === "featured" ? '<span class="featured">Featured</span>' : ""}
        ${item.invite_only || channelTitle(item) === channelIdentity(item) ? "" : `<small class="handle">@${item.id}</small>`}
        <small>${count} ${count === 1 ? "track" : "tracks"}${followerLabel(item)}</small></span></a>
        ${followButton(item)}</li>`;
    }).join("")}</ul>`;
    if (!status && !publicChannels.length) status = "No public channels have been added yet.";
    else if (!status && !matches.length) status = `No channels match “${$("#explore-q").value.trim()}”.`;
    return setStatus("#explore-status", status);
  }

  const { mixed } = rankFeed(T, publicIds, feedFollows || follows, topPlays, isBlacklisted);
  if (loaded) countLabel.textContent = `${mixed.length} ${mixed.length === 1 ? "track" : "tracks"}`;
  const shown = mixed.slice(0, feedLimit);
  feedOrder = mixed.map((track) => track.id);
  content.innerHTML = `<div class="track-head track-grid" aria-hidden="true"><span>Title</span><span>Artist / Channel</span><span>Time</span></div>
    <ul id="explore-list" aria-label="Recommended tracks">${shown.map((track) => trackRow(track)).join("")}</ul>
    ${mixed.length > shown.length ? '<button type="button" class="btn feed-more" data-feed-more-posts>Show more</button>' : ""}`;
  if (!status && !publicChannels.length) status = "No public channels have been added yet.";
  else if (!status && !mixed.length) status = "Nothing to play here yet. Check back after the next sync.";
  setStatus("#explore-status", status);
}

$("#explore-q").oninput = () => { feedLimit = 12; renderExplore(); };

function setFollow(id, enabled, listener) {
  channelSelections.delete(id);
  if (enabled) follows.set(id, true);
  else follows.delete(id);
  followRevision++;
  if (!listener) saveGuestFollows();
  showChannelOptions();
  updateChannelLinks();
  render();
  for (const button of $$(`#page-explore [data-follow="${id}"]`)) {
    button.textContent = enabled ? "Unfollow" : "Follow";
    button.setAttribute("aria-pressed", enabled);
    button.setAttribute("aria-label", `${enabled ? "Unfollow" : "Follow"} ${channelName(id)}`);
  }
}

function updateNowFollow() {
  const holder = $("#follow-now");
  const id = currentTrack?.channel;
  holder.hidden = !id || !channels.has(id);
  if (holder.hidden) return;
  const following = follows.has(id);
  const toggle = $("#follow-toggle");
  toggle.textContent = following ? "Unfollow" : "Follow";
  toggle.setAttribute("aria-pressed", following);
  toggle.setAttribute("aria-label", `${following ? "Unfollow" : "Follow"} ${channelName(id)}`);
  if (!following) $("#follow-confirm").hidden = true;
  toggle.hidden = !$("#follow-confirm").hidden;
}

$("#follow-toggle").onclick = async ({ currentTarget }) => {
  const id = currentTrack?.channel;
  if (!id) return;
  if (follows.has(id)) {
    $("#follow-confirm").hidden = false;
    currentTarget.hidden = true;
    $("#follow-no").focus();
    return;
  }
  await changeFollow(id, true, currentTarget);
};
$("#follow-no").onclick = () => {
  $("#follow-confirm").hidden = true;
  $("#follow-toggle").hidden = false;
  $("#follow-toggle").focus();
};
$("#follow-yes").onclick = async ({ currentTarget }) => {
  const id = currentTrack?.channel;
  $("#follow-confirm").hidden = true;
  $("#follow-toggle").hidden = false;
  if (id) await changeFollow(id, false, currentTarget);
  $("#follow-toggle").focus();
};

async function changeFollow(id, enabled, button) {
  if (offlineListener) return toast("Connect to update your followed channels.");
  const listener = account?.id;
  const restoreFocus = button.matches(":focus-visible");
  button.disabled = true;
  try {
    const data = listener ? await communityApi(`/follows/${id}`, enabled ? "PUT" : "DELETE") : null;
    if (account?.id !== listener) return;
    if (!enabled) {
      notificationChannels.delete(id);
      preferenceRevision++;
    }
    if (data?.follower_count != null && channelInfo.has(id)) channelInfo.get(id).follower_count = data.follower_count;
    // A follow should not move the track under a finger, even on "Show more".
    const inFeed = pageRoute() === "explore";
    if (inFeed) feedFollows ??= new Set(follows.keys());
    setFollow(id, enabled, listener);
    updateProfileFollowers();
    if (!$("#page-explore").hidden && !inFeed) {
      renderExplore();
    }
    toast(`${enabled ? "Following" : "Unfollowed"} ${channelName(id)}`);
    if (!enabled && channelInfo.get(id)?.visibility === "private") await load(false, true);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    if (restoreFocus && document.activeElement === document.body) {
      const current = button.isConnected ? button : $(`#page-explore [data-follow="${id}"]`);
      current?.focus({ preventScroll: true });
    }
  }
}

const followersDialog = $("#followers-dialog");
const followersMore = $("#followers-more");
let followerListRequest;

async function showFollowers(channel, after) {
  const request = {};
  followerListRequest = request;
  followersMore.disabled = true;
  setStatus("#followers-status", "Loading followers…");
  try {
    const data = await communityApi(`/channels/${channel}/followers${after ? "?after=" + encodeURIComponent(after) : ""}`);
    if (followerListRequest !== request || !followersDialog.open) return;
    $("#followers-list").insertAdjacentHTML("beforeend", data.followers.map((user) => `<li><span>
      <strong dir="auto">${esc(user.display_name || "@" + user.username)}</strong>
      ${user.display_name ? `<small>@${esc(user.username)}</small>` : ""}</span></li>`).join(""));
    setStatus("#followers-status", data.followers.length || after ? "" : "No followers yet.");
    followersMore.hidden = !data.next;
    followersMore.onclick = () => showFollowers(channel, data.next);
  } catch (error) {
    if (followerListRequest !== request || !followersDialog.open) return;
    formError("#followers-status", error.message);
  } finally {
    if (followerListRequest === request) followersMore.disabled = false;
  }
}

// A Library unfollow removes every track from that source. Confirm the
// channel before changing the list, especially for invite-only channels.
const unfollowDialog = $("#unfollow-dialog");
function confirmLibraryUnfollow(button) {
  const id = button.dataset.follow;
  $("#unfollow-title").textContent = `Unfollow ${channelName(id)}?`;
  unfollowDialog.returnValue = "";
  unfollowDialog.onclose = () => {
    if (unfollowDialog.returnValue === "unfollow" && follows.has(id)) void changeFollow(id, false, button);
  };
  unfollowDialog.showModal();
}

function trackRowAction({ target }) {
  const action = target.closest("button");
  const row = action?.closest("li[data-id]");
  if (!row) return;
  const { id } = row.dataset;
  if (action.hasAttribute("data-feed-fav")) return toggleFav(id);
  if (action.hasAttribute("data-feed-more")) return openTrackMenu(byId(id), action);
  const library = row.closest("#list");
  if (library && action.hasAttribute("data-follow")) return confirmLibraryUnfollow(action);
  if (!action.hasAttribute("data-feed-play")) return;
  if (library) useLibraryQueue();
  else {
    playlistChannel = row.closest("[data-playlist]")?.dataset.playlist || null;
    playlistTracks = playlistChannel ? null : feedOrder.slice();
  }
  if (isActiveTrack(id)) {
    nextPick = null;
    renderNext();
    return openFullPlayer(action);
  }
  play(id);
}
$("#list").addEventListener("click", trackRowAction);
$("#explore-content").addEventListener("click", trackRowAction);

$("#page-explore").onclick = async ({ target }) => {
  const followersLink = target.closest("[data-followers]");
  if (followersLink) {
    const id = followersLink.dataset.followers;
    $("#followers-title").textContent = `${channelName(id)} followers`;
    $("#followers-list").replaceChildren();
    followersMore.hidden = true;
    followersDialog.showModal();
    return showFollowers(id);
  }
  const follow = target.closest("[data-follow]");
  if (follow) return changeFollow(follow.dataset.follow, !follows.has(follow.dataset.follow), follow);
  const notify = target.closest("[data-notify]");
  if (notify) {
    const id = notify.dataset.notify;
    const listener = account?.id;
    const enabled = !notificationChannels.has(id);
    notify.disabled = true;
    try {
      await communityApi(`/follows/${id}/notifications`, "PUT", { enabled });
      if (account?.id !== listener || !follows.has(id)) return;
      if (enabled) notificationChannels.add(id);
      else notificationChannels.delete(id);
      preferenceRevision++;
      const rendered = $(`[data-notify="${id}"]`);
      rendered?.setAttribute("aria-pressed", enabled);
      if (rendered) rendered.querySelector("span").textContent = enabled ? "Notifications on" : "Notify me";
    } catch (error) {
      showFormError(error.message);
    } finally {
      notify.disabled = false;
    }
    return;
  }
  if (target.closest("[data-more-playlists]")) {
    playlistLimit += playlistPageSize;
    renderPlaylists();
    return;
  }
  const more = target.closest("[data-feed-more-posts]");
  if (more) { feedLimit += 12; return renderExplore(); }
  const button = target.closest("[data-explore-play]");
  if (button) {
    const id = button.dataset.explorePlay;
    if (isActiveTrack(id)) return toggle();
    playlistChannel = byId(id)?.channel || null;
    playlistTracks = null;
    play(id);
  }
};

function selectSettings(name) {
  for (const button of $$("[data-setting]")) button.setAttribute("aria-pressed", button.dataset.setting === name);
  for (const panel of $$("[data-settings-panel]")) panel.hidden = panel.dataset.settingsPanel !== name;
  if (name === "storage") void refreshCacheUsage();
}

$("#page-settings").addEventListener("click", ({ target }) => {
  const tab = target.closest("[data-setting]");
  if (tab) selectSettings(tab.dataset.setting);
});
$(".channel-rail > a").onclick = () => selectSettings("playlist");
$("#profile-channels").onclick = () => $("#channel-request").focus();
$("#profile-edit").onclick = () => {
  const editor = $("#profile-editor");
  setExpanded(editor, true);
  editor.querySelector("input").focus();
};

const accountParams = () => new URLSearchParams(location.hash.match(/^#account\?(.*)$/)?.[1]);
const isInviteToken = (token) => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
const guestAccountDialog = $("#guest-account-dialog");
const guestAccountContent = $("#guest-account-content");
let guestPromptShown = false;

function renderGuestAccount() {
  const action = accountMode;
  const modes = [["login", "Sign in"], ["signup", "Create account"]];
  if (action === "forgot") modes[1] = ["forgot", "Reset password"];
  guestAccountContent.innerHTML = `<div class="settings-tabs" aria-label="Account options">${modes
    .map(([mode, label]) => `<button type="button" data-account-mode="${mode}" aria-pressed="${action === mode}">${label}</button>`).join("")}</div>
    <form class="fields" data-account-action="${action}">
      ${usernameField()}
      ${action === "forgot" ? "" : passwordField("Password", "password", action === "signup" ? "new-password" : "current-password")}
      ${CFG.recovery && action === "login" ? '<button class="forgot-password" type="button" data-account-mode="forgot">Forgot password?</button>' : ""}
      ${action === "signup" ? `${passwordField("Confirm password", "password_confirmation", "new-password")}
        <label>Email (optional)<input type="email" name="email" autocomplete="email"><small>You can add this later in Account settings.</small></label>` : ""}
      ${action !== "forgot" ? `<div class="policy-acceptance">
        <label><input type="checkbox" name="privacy_policy_version" value="${esc(CFG.privacyPolicyVersion)}" required> I accept the Privacy Policy.</label>
        <a href="/privacy" target="_blank" rel="noopener" aria-label="Read the Privacy Policy (opens in a new tab)">Read it</a>
      </div>` : ""}
      ${submit(action === "forgot" ? "Send reset link" : modes.find(([mode]) => mode === action)[1])}
    </form>`;
}

function openGuestAccount() {
  if (!CFG.accounts || !accountLoaded || account || guestAccountDialog.open) return;
  guestPromptShown = true;
  try { sessionStorage.setItem("ttv_guest_prompt", "1"); } catch {}
  $("#guest-account-description").textContent = isInviteToken(accountParams().get("invite"))
    ? "Sign in or create an account to accept this channel invite."
    : "Sign in to sync your likes, follows and listening history.";
  setStatus("#guest-account-status", "");
  const alert = guestAccountDialog.querySelector(".form-alert");
  if (alert) alert.hidden = true;
  renderGuestAccount();
  guestAccountDialog.showModal();
  guestAccountContent.querySelector("input").focus();
}

function maybeShowGuestPrompt() {
  if (navigator.onLine && !usingSavedList && !guestPromptShown && cookieNotice.hidden && pageRoute() === "home" && !sharedKey) openGuestAccount();
}

cookieNotice.addEventListener("dismiss", maybeShowGuestPrompt);

guestAccountContent.onclick = ({ target }) => {
  const mode = target.closest("[data-account-mode]")?.dataset.accountMode;
  if (!mode) return;
  accountMode = mode;
  setStatus("#guest-account-status", "");
  const alert = guestAccountDialog.querySelector(".form-alert");
  if (alert) alert.hidden = true;
  renderGuestAccount();
  guestAccountContent.querySelector("input").focus();
};

function avatarFields(custom, resetLabel) {
  return `<label>Profile image<input name="image" type="file" accept="image/jpeg,image/png,image/webp">
      <small>JPEG, PNG or WebP up to 2 MB</small></label>
    <div class="collection-actions">${submit("Upload image")}
      ${custom ? `<button class="btn" type="submit" value="remove" formnovalidate>${resetLabel}</button>` : ""}</div>`;
}

function renderAccount() {
  const content = $("#account-content");
  const intro = $("#account-intro");
  const controls = $("#profile-controls");
  const params = accountParams();
  const recovery = params.has("verify") || params.has("reset");
  const invite = params.get("invite");
  if (account && !recovery && isInviteToken(invite)) {
    location.replace(`#invite/${invite}`);
    return;
  }
  $("#profile-actions").hidden = !account || recovery;
  $("#profile-guest").hidden = !CFG.accounts || (!!account && !recovery);
  controls.hidden = !account || recovery;
  if (controls.hidden) controls.replaceChildren();
  if (!CFG.accounts) {
    content.replaceChildren();
    return;
  }
  if (recovery) {
    const verify = params.has("verify");
    intro.textContent = verify ? "Confirm this email address for password recovery." : "Set a new password for your account.";
    content.innerHTML = `<form class="fields" data-account-action="${verify ? "verify" : "reset"}">
      ${verify ? "" : passwordField("New password", "password", "new-password")}${submit(verify ? "Verify email" : "Reset password")}</form>`;
    return;
  }
  if (!accountLoaded) {
    intro.textContent = "Checking your session…";
    content.replaceChildren();
    return;
  }
  if (!account) {
    intro.textContent = isInviteToken(invite) ? "Sign in or create an account to accept the channel invite."
      : "Sign in to sync your library and listening history.";
    content.innerHTML = '<button class="btn primary" type="button" id="open-guest-account" aria-haspopup="dialog">Sign in or create an account</button>';
    $("#open-guest-account").onclick = openGuestAccount;
    if (isInviteToken(invite)) openGuestAccount();
    return;
  }
  content.replaceChildren();
  controls.innerHTML = `
    <section class="settings-section">
      <p id="profile-edit-status" role="status"></p>
      <ul class="expand-list">${expandableRow("Edit profile", `<form class="fields" data-account-action="profile">
          <label>Display name<input name="display_name" value="${esc(account.display_name)}" maxlength="60" autocomplete="nickname"></label>${submit("Save display name")}
        </form>
        <form class="fields avatar-fields" data-account-action="avatar">${avatarFields(account.avatar_revision, "Remove image")}</form>`, 'id="profile-editor"')}</ul>
    </section>
    <section class="settings-section"><h2>Your channels</h2>
      <p>Paste a public Telegram username or an invite link. Music from invite-only channels starts private. After approval, you can share a tynx invite with specific people or make the music public. Your Telegram invite stays private.</p>
      <form class="fields" data-account-action="request">
        <label>Telegram username or invite link<input id="channel-request" name="channel" placeholder="@channel or t.me/+…" maxlength="130" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="channel-request-status"></label>${submit("Request channel")}
      </form>
      <p id="channel-request-status" role="status"></p>
      <ul class="collection-list">${ownedChannels.map((item) => `<li><div class="collection-main"><span>
        ${item.status === "approved" ? `<a href="#explore/${item.id}"><strong dir="auto">${esc(channelTitle(item))}</strong></a>` : `<strong dir="auto">${esc(channelTitle(item))}</strong>`}
        <small>${item.status === "pending" ? "Awaiting review" : item.status === "rejected" ? "Request declined" : `${item.visibility === "private" ? "Private" : "Public"} · ${item.tier === "featured" ? "Featured" : "Normal"}${followerLabel(channelInfo.get(item.id) || item)}`}</small></span></div>
        <div class="collection-actions">
          ${item.status === "approved" ? `<button type="button" class="btn" data-channel-visibility="${item.visibility === "private" ? "public" : "private"}" data-channel="${item.id}">Make music ${item.visibility === "private" ? "public" : "private"}</button>` : ""}
          ${item.status === "approved" ? `<button type="button" class="btn" data-manage-invite="${item.id}" aria-haspopup="dialog" aria-controls="channel-invite-dialog">Invite link</button>` : ""}
          <button type="button" class="btn" data-remove-channel="${item.id}">Remove</button>
        </div>
        ${item.status === "approved" ? `<ul class="expand-list">${expandableRow("Channel image", `<form class="fields avatar-fields" data-account-action="channel-avatar" data-channel="${item.id}">
            ${avatarFields(item.avatar_revision, "Use Telegram image")}
          </form>`)}</ul>` : ""}
        </li>`).join("")}</ul>
    </section>`;
}

function renderAccountSettings() {
  const content = $("#account-settings-content");
  if (!account) {
    content.replaceChildren();
    return;
  }
  content.innerHTML = `
      <p>Signed in as <strong>@${esc(account.username)}</strong></p>
      <ul class="expand-list">${expandableRow("Change username", `<form class="fields" data-account-action="username">${usernameField(account.username)}
          ${passwordField("Current password")}${submit("Save username")}</form>`)}
      ${expandableRow("Change password", `<form class="fields" data-account-action="password">${passwordField("Current password")}
          ${passwordField("New password", "new_password", "new-password")}${submit("Save password")}</form>`)}
      ${expandableRow("Recovery email", `<p>${account.email ? `Verified: ${esc(account.email)}` : "A verified email lets you reset your password."}</p>
        ${account.pending_email ? `<p>Awaiting verification: ${esc(account.pending_email)}</p>` : ""}
        <form class="fields" data-account-action="email">
          <label>Recovery email<input type="email" name="email" autocomplete="email" value="${esc(account.pending_email || "")}"></label>
          ${passwordField("Current password")}
          <div class="collection-actions"><button class="btn primary" type="submit" value="verify">${CFG.recovery ? "Send verification link" : "Save email"}</button>
          ${account.email || account.pending_email ? '<button class="btn" type="submit" value="remove" formnovalidate>Remove email</button>' : ""}</div>
        </form>
        ${CFG.recovery ? "" : "<p>Email verification is currently unavailable.</p>"}`)}
      ${expandableRow("Delete account", `<p>This deletes your account, listening history, likes, blacklist, and all channels you own from tynx.</p>
        <form class="fields" data-account-action="delete">${passwordField("Current password")}${submit("Permanently delete my account")}</form>`)}</ul>
      <button class="btn" type="button" data-logout>Sign out</button>`;
}

async function updateCommunity() {
  await refreshAccount();
  await load(false, true);
}

async function submitAccount(event) {
  event.preventDefault();
  const { currentTarget } = event;
  const form = event.target;
  const action = form.dataset.accountAction;
  const inDialog = currentTarget === guestAccountContent;
  const inSettings = currentTarget.id === "account-settings-content";
  const status = inDialog ? "#guest-account-status" : inSettings ? "#account-settings-status" : ["profile", "avatar"].includes(action) ? "#profile-edit-status"
    : ["request", "channel-avatar"].includes(action) ? "#channel-request-status" : "#account-status";
  const fields = Object.fromEntries(new FormData(form));
  const button = event.submitter || form.querySelector("[type=submit]");
  if (action === "delete" && !confirm("Permanently delete your account and its channels?")) return;
  let channelRequest;
  if (action === "request") {
    try {
      channelRequest = parseChannel(fields.channel, true);
    } catch (error) {
      form.elements.channel.setAttribute("aria-invalid", "true");
      formError(status, error.message);
      return;
    }
  }
  button.disabled = true;
  setStatus(status, "Saving…");
  let emailWarning = "";
  try {
    let message;
    if (action === "request") {
      await communityApi("/channels", "POST", channelRequest);
      message = "Channel requested.";
    } else if (action === "profile") {
      await communityApi("/account/profile", "PATCH", fields);
      message = "Display name saved.";
    } else if (action === "avatar" || action === "channel-avatar") {
      const remove = button.value === "remove";
      const channelImage = action === "channel-avatar";
      const path = channelImage ? `/channels/${form.dataset.channel}/avatar` : "/account/avatar";
      if (!remove && (!fields.image?.size || fields.image.size > 2 * 1024 * 1024)) {
        throw new Error("Choose an image up to 2 MB.");
      }
      await communityApi(path, remove ? "DELETE" : "PUT", remove ? undefined : fields.image);
      message = remove ? (channelImage ? "Telegram channel image restored." : "Profile image removed.") : "Image saved.";
    } else if (action === "username") {
      await communityApi("/account/username", "PUT", fields);
      LS.set("account_changed", Date.now());
      message = "Username changed.";
    } else if (action === "email") {
      const remove = button.value === "remove";
      if (!remove && !fields.email) throw new Error("Enter a recovery email address.");
      const { verification_sent: sent } = await communityApi("/account/email", "PUT", { email: remove ? null : fields.email, password: fields.password });
      message = remove ? "Recovery email removed." : sent ? "Check your inbox for the verification link." : "Email saved for verification.";
    } else if (action === "password") {
      await communityApi("/account/password", "PUT", fields);
      message = "Password changed.";
    } else if (action === "delete") {
      await communityApi("/account", "DELETE", fields);
      LS.set("account_changed", Date.now());
      accountMode = "login";
      message = "Account deleted. You can continue as a guest.";
    } else {
      if (action === "verify" || action === "reset") fields.token = accountParams().get(action);
      if (action === "signup") {
        if (fields.password !== fields.password_confirmation) {
          form.elements.password_confirmation.setAttribute("aria-invalid", "true");
          form.elements.password_confirmation.focus();
          throw new Error("The passwords do not match.");
        }
        fields.email = fields.email.trim() || null;
      }
      const result = await communityApi(`/account/${action}`, "POST", fields);
      if (action === "verify" || action === "reset") history.replaceState(null, "", "#profile");
      if (["login", "signup", "reset"].includes(action)) LS.set("account_changed", Date.now());
      message = {
        verify: "Recovery email verified.", reset: "Password reset. You can sign in with your new password.",
        login: "Signed in.", signup: result.verification_sent ? "Account created. Check your email for a verification link." : "Account created.",
        forgot: "If that username has a verified email, a reset link is on its way.",
      }[action];
      if (action === "signup" && result.verification_sent === false) {
        emailWarning = "Account created. The verification email could not be sent. Retry in Account settings.";
      }
      if (action === "reset") accountMode = "login";
    }
    if (action !== "forgot") await updateCommunity();
    if (action === "delete") {
      selectSettings("appearance");
      $("#account-settings-status").textContent = "";
      renderAccount();
      location.hash = "#profile";
      setStatus("#account-status", message);
    } else if (inSettings) {
      renderAccountSettings();
      const saved = currentTarget.querySelector(`[data-account-action="${action}"]`);
      const row = saved?.closest(".expand-row");
      if (row) {
        setExpanded(row, true);
        if (!$("#page-settings").hidden) row.querySelector(".expand-trigger").focus();
      }
      setStatus(status, message);
    } else {
      if (action !== "forgot" && !$("#page-profile").hidden) renderAccount();
      const notice = $(status);
      if (notice) setStatus(status, message);
      if (account && ["login", "signup", "verify"].includes(action)) toast(message, 4500);
      if (action === "signup" && !$("#page-profile").hidden && $("#channel-request")) {
        setStatus("#channel-request-status", message);
        $("#channel-request").focus();
      }
      if (["profile", "avatar", "channel-avatar"].includes(action) && notice) {
        const editor = (action === "channel-avatar"
          ? $(`[data-account-action="channel-avatar"][data-channel="${form.dataset.channel}"]`)?.closest(".expand-row")
          : $("#profile-editor"));
        if (editor) {
          setExpanded(editor, true);
          editor.querySelector(".expand-trigger").focus();
        }
      }
      if (emailWarning) showFormError(emailWarning);
    }
  } catch (error) {
    formError(status, error.message);
  } finally {
    button.disabled = false;
  }
}

for (const id of ["guest-account-content", "account-content", "profile-controls", "account-settings-content"]) $(`#${id}`).onsubmit = submitAccount;
guestAccountContent.oninput = ({ target }) => {
  const confirmation = target.form?.elements.password_confirmation;
  if (confirmation?.hasAttribute("aria-invalid")) {
    confirmation.removeAttribute("aria-invalid");
    setStatus("#guest-account-status", "");
  }
};
$("#profile-controls").oninput = ({ target }) => {
  if (target.id === "channel-request" && target.hasAttribute("aria-invalid")) {
    target.removeAttribute("aria-invalid");
    setStatus("#channel-request-status", "");
  }
};

async function handleAccountClick({ target }) {
  const button = target.closest("button");
  if (!button || button.type === "submit") return;
  const { channel, channelVisibility, removeChannel, manageInvite } = button.dataset;
  if (manageInvite) return openChannelInvite(ownedChannels.find((item) => item.id === manageInvite));
  if (!channelVisibility && !removeChannel) return;
  if (removeChannel && !confirm(`Permanently remove ${channelTitle(ownedChannels.find((item) => item.id === removeChannel) ?? { id: removeChannel })} from tynx?`)) return;
  const status = "#channel-request-status";
  button.disabled = true;
  try {
    if (channelVisibility) {
      await communityApi(`/channels/${channel}`, "PATCH", { visibility: channelVisibility });
    } else if (removeChannel) {
      await communityApi(`/channels/${removeChannel}`, "DELETE");
    }
    await updateCommunity();
    renderAccount();
    if ($(status)) setStatus(status, removeChannel ? "Channel removed." : `Music is now ${channelVisibility} on tynx.`);
  } catch (error) {
    formError(status, error.message);
  } finally {
    button.disabled = false;
  }
}

$("#account-content").onclick = $("#profile-controls").onclick = handleAccountClick;
$("#account-settings-content").onclick = async ({ target }) => {
  const button = target.closest("[data-logout]");
  if (!button) return;
  button.disabled = true;
  try {
    await stopListening(au);
    await communityApi("/account/logout", "POST");
    LS.set("account_changed", Date.now());
    accountMode = "login";
    await updateCommunity();
    renderAccountSettings();
    if (!$("#page-settings").hidden) $('[data-setting="appearance"]').focus();
    toast("Signed out.");
  } catch (error) {
    formError("#account-settings-status", error.message);
  } finally {
    button.disabled = false;
  }
};

/* ---------- channel invite links ---------- */
const channelInviteDialog = $("#channel-invite-dialog");
const createInvite = $("#create-channel-invite");
const revokeInvite = $("#revoke-channel-invite");
const closeInvite = $("#close-channel-invite");
const inviteLink = $("#channel-invite-link");
let inviteChannel;

function showChannelInviteButtons() {
  createInvite.textContent = inviteChannel.follow_invite_active ? "Replace invite link" : "Create invite link";
  createInvite.classList.toggle("primary", !inviteLink.value);
  revokeInvite.hidden = !inviteChannel.follow_invite_active;
  $("#channel-invite-copy").hidden = !inviteLink.value;
}

function openChannelInvite(channel) {
  if (!channel) return;
  inviteChannel = channel;
  inviteLink.value = "";
  const name = channels.has(channel.id) ? channelName(channel.id) : channelTitle(channel);
  $("#channel-invite-description").textContent = channel.visibility === "private"
    ? `Anyone who accepts the link can follow and listen to ${name} on tynx.`
    : `Share a link that lets people follow ${name} on tynx.`;
  setStatus("#channel-invite-status", channel.follow_invite_active ? "Replacing or disabling the link only affects new invitations." : "");
  showChannelInviteButtons();
  channelInviteDialog.showModal();
}

async function changeChannelInvite(method) {
  const channel = inviteChannel;
  const listener = account?.id;
  createInvite.disabled = revokeInvite.disabled = closeInvite.disabled = true;
  setStatus("#channel-invite-status", method === "POST" ? "Creating link…" : "Disabling link…");
  try {
    const { token } = await communityApi(`/channels/${channel.id}/invite`, method);
    if (account?.id !== listener) return;
    channel.follow_invite_active = Boolean(token);
    if (!channelInviteDialog.open) return;
    const url = new URL(location.pathname, location.origin);
    if (token) url.hash = `invite/${token}`;
    inviteLink.value = token ? url.href : "";
    showChannelInviteButtons();
    setStatus("#channel-invite-status", token ? "Copy this link before closing." : "Invite link disabled. Existing follows are still active.");
  } catch (error) {
    if (channelInviteDialog.open && account?.id === listener) formError("#channel-invite-status", error.message);
    return;
  } finally {
    createInvite.disabled = revokeInvite.disabled = closeInvite.disabled = false;
  }
  (method === "POST" ? $("#copy-channel-invite") : createInvite).focus();
}

createInvite.onclick = () => changeChannelInvite("POST");
revokeInvite.onclick = () => changeChannelInvite("DELETE");
channelInviteDialog.oncancel = (event) => {
  if (closeInvite.disabled) event.preventDefault();
};
$("#copy-channel-invite").onclick = () => copyLink(inviteLink, $("#channel-invite-status"));

const inviteToken = () => location.hash.match(/^#invite\/([A-Za-z0-9_-]{43})$/)?.[1];

function renderInvite() {
  const token = inviteToken();
  const signIn = $("#invite-sign-in");
  const available = CFG.accounts && Boolean(token);
  signIn.hidden = !available || !accountLoaded || Boolean(account);
  $("#accept-invite").hidden = !available || !account;
  if (!signIn.hidden) signIn.href = `#account?invite=${token}`;
  setStatus("#invite-status", !CFG.accounts ? "Channel invites are unavailable on this player."
    : !token ? "This invite link is invalid."
    : !accountLoaded ? "Checking your session…"
    : account ? "Accept the invite to follow this channel on tynx."
    : "Sign in or create an account to follow this channel.", !available);
}

$("#accept-invite").onclick = async ({ currentTarget }) => {
  const token = inviteToken();
  const listener = account?.id;
  if (!token || !listener) return;
  currentTarget.disabled = true;
  setStatus("#invite-status", "Accepting invite…");
  try {
    const { id } = await communityApi("/follows/invite", "POST", { token });
    await updateCommunity();
    if (inviteToken() !== token || account?.id !== listener) return;
    history.replaceState(null, "", `#explore/${id}`);
    showPage(true);
    toast(`Following ${channelName(id)}`);
  } catch (error) {
    if (inviteToken() === token) formError("#invite-status", error.message);
  } finally {
    currentTarget.disabled = false;
  }
};

/* ---------- in-app notifications and activity ---------- */
let inbox = null;
let inboxRequest = null;
let inboxError = "";
const inboxTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function renderNotifications() {
  const badge = $("#notifications-badge");
  const unread = inbox?.filter((item) => item.unread).length || 0;
  badge.hidden = !account || !unread;
  badge.textContent = unread;
  $("#notifications-read").hidden = !unread;
  if ($("#page-notifications").hidden) return;
  setStatus("#notifications-status", !account ? "Sign in to see your notifications."
    : inboxError || (!inbox ? "Loading notifications…" : inbox.length ? "" : "No notifications yet. Follow a channel and turn on notifications for new tracks."), Boolean(inboxError));
  $("#notifications-list").innerHTML = (inbox || []).map((item) => {
    const approval = item.track_id === 0;
    const source = channelInfo.get(item.channel_id);
    const href = approval ? "#profile" : trackHref(`${item.channel_id}:${item.track_id}`);
    return `<li class="notification-item${item.unread ? " unread" : ""}">
      <a class="collection-main" href="${href}" data-notification="${item.id}"><span>
        <strong dir="auto">${esc(approval ? `${item.title} was approved` : item.title)}</strong>
        <small>${approval ? "Channel request" : source ? `New track · ${esc(channelTitle(source))}` : "New track"} ·
          ${inboxTime.format(new Date(item.created_at))}${item.unread ? " · Unread" : ""}</small>
      </span></a>
      ${item.unread ? `<button class="btn" type="button" data-notification-read="${item.id}">Mark as read</button>` : ""}
    </li>`;
  }).join("");
}

async function refreshNotifications() {
  if (!account || inboxRequest) return;
  const listener = account.id;
  const request = communityApi("/notifications", "GET", undefined, false, true);
  inboxRequest = request;
  try {
    const items = await request;
    if (account?.id !== listener || inboxRequest !== request) return;
    const previous = inbox && new Set(inbox.map((item) => item.id));
    const fresh = previous ? items.filter((item) => item.unread && !previous.has(item.id)) : [];
    inbox = items;
    inboxError = "";
    if (fresh.some((item) => !item.track_id)) {
      void refreshAccount().then(() => {
        if (!$("#page-profile").hidden && !document.activeElement?.closest("#profile-controls form")) renderAccount();
        return load(true);
      }).catch(() => {});
    }
    if (fresh.length && $("#page-notifications").hidden && !document.querySelector("dialog:modal")) {
      toast(fresh.length === 1 ? "You have a new notification." : `You have ${fresh.length} new notifications.`);
    }
  } catch (error) {
    if (account?.id === listener && inboxRequest === request) inboxError = error.message;
  } finally {
    if (inboxRequest === request) {
      inboxRequest = null;
      renderNotifications();
    }
  }
}

async function markNotifications(ids, keepalive = false) {
  if (!ids.length || !account) return;
  const listener = account.id;
  try {
    await communityApi("/notifications/read", "POST", ids, keepalive);
    if (account?.id !== listener) return;
    inboxRequest = null;
    for (const item of inbox || []) if (ids.includes(item.id)) item.unread = false;
    renderNotifications();
  } catch (error) {
    if (account?.id === listener) showFormError(error.message);
  }
}

$("#notifications-read").onclick = () => markNotifications(inbox.filter((item) => item.unread).map((item) => item.id));
$("#notifications-list").onclick = ({ target }) => {
  const action = target.closest("[data-notification], [data-notification-read]");
  if (!action) return;
  const { notification, notificationRead } = action.dataset;
  const item = inbox.find((entry) => entry.id === Number(notification || notificationRead));
  if (item?.unread) void markNotifications([item.id], Boolean(notification));
};

let activeSince = performance.now(), lastInteraction = activeSince;
for (const event of ["pointerdown", "keydown", "scroll"]) {
  addEventListener(event, () => {
    const now = performance.now();
    if (now - lastInteraction > 120000) activeSince = now;
    lastInteraction = now;
  }, { passive: true });
}
document.addEventListener("visibilitychange", () => {
  activeSince = performance.now();
  if (!document.hidden) {
    lastInteraction = activeSince;
    void refreshNotifications();
  }
});
setInterval(() => {
  const now = performance.now();
  if (!account || document.hidden || now - lastInteraction > 120000 || now - activeSince < 15000) return;
  activeSince = now;
  void communityApi("/account/activity", "POST", undefined, false, true).catch(() => {});
}, 16000);
setInterval(() => { if (account && !document.hidden) void refreshNotifications(); }, 60000);

function renderCommunityPage(page) {
  if (page === "home") {
    renderHome();
    void refreshHomeWeek();
  }
  if (pageRoute() !== "explore") feedFollows = undefined;
  if (page === "explore") renderExplore();
  if (page === "invite") renderInvite();
  if (page === "settings") {
    renderAccountSettings();
    void refreshCacheUsage();
  }
  if (page === "notifications") {
    renderNotifications();
    void refreshNotifications();
  }
  if (page === "profile") {
    renderAccount();
    void refreshHistory();
  }
}

async function startCommunity() {
  if (CFG.accounts) {
    $("#cache-hint").textContent = "The player saves the current and next tracks for offline playback. Online playback checks access first. Lowering the limit removes the least-played audio first. Browser storage limits still apply.";
  }
  applyGuestFollows();
  loadBlacklist(LS.get("blacklist", []));
  updateProfileIdentity();
  showChannelOptions();
  updateChannelLinks();
  renderSharedTrack();
  showPage();
  if (CFG.accounts && navigator.onLine) {
    try {
      await refreshAccount(AbortSignal.timeout?.(6000));
      try { guestPromptShown ||= sessionStorage.getItem("ttv_guest_prompt") === "1"; } catch {}
      maybeShowGuestPrompt();
    } catch (error) {
      setStatus("#account-status", error.message, true);
    }
    accountLoaded = true;
    if (!$("#page-invite").hidden) renderInvite();
    if (!$("#page-profile").hidden) renderAccount();
    if (!$("#page-settings").hidden) renderAccountSettings();
  }
  accountLoaded = true;
  await load();
}

void startCommunity();
addEventListener("offline", () => { void load(false, true); });
addEventListener("online", async () => {
  saveListening();
  if (CFG.accounts) await refreshAccount().catch(() => {});
  await load(false, true);
});
addEventListener("storage", async ({ key }) => {
  if (key !== "tw_account_changed" || !CFG.accounts) return;
  try {
    await updateCommunity();
    showPage();
  } catch (error) {
    toast(error.message);
  }
});
setInterval(() => {
  if (document.hidden || !navigator.onLine) return;
  void load(true);
  if (!$("#page-home").hidden) {
    renderHome();
    void refreshHomeWeek();
  }
}, 300000);

setInterval(() => {
  if (CFG.accounts && !document.hidden && navigator.onLine &&
      (T.some((track) => track.ready === false) || [...channelInfo.values()].some((channel) => channel.importing))) {
    void load(true);
  }
}, 60000);
