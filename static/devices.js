/* One output per signed-in listener. Controllers never load a second audio stream. */
deviceSync = (() => {
  const button = $("#devices-button");
  const dialog = $("#devices-dialog");
  const list = $("#devices-list");
  const status = $("#devices-status");
  const retry = $("#devices-retry");
  const agent = navigator.userAgent;
  const platform = /iPhone|iPod/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad"
    : /Android/.test(agent) ? "Android" : /Windows/.test(agent) ? "Windows"
    : /Macintosh/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "Device";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox|FxiOS/.test(agent) ? "Firefox"
    : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "Browser";
  const name = platform + " · " + browser;
  let socket, room, reconnect, failed = false, attempts = 0;
  let receivedAt = 0, tick, publishTimer, moveTimer, waitingForCatalog;
  let restoredLibrary, needsTap = false;
  let lastSent, lastSentAt = 0;
  const sliderTimers = new Map();
  const remote = () => Boolean(room && room.self !== room.owner);
  const output = () => room?.devices.find(device => device.id === room.owner);

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function display() {
    button.hidden = !account;
    if (!account) dialog.close();
    button.classList.toggle("remote", remote());
    const label = remote() ? "Output · " + output().name : "Playback devices";
    button.title = label;
    button.setAttribute("aria-label", label);
    $("#output-label").textContent = remote() ? label : "";
    retry.hidden = !failed;
    if (!room) {
      status.textContent = failed ? "Device control is offline. You can still play here." : "Connecting…";
      list.replaceChildren();
      return;
    }
    status.textContent = room.moving ? "Switching playback…"
      : room.devices.length === 1 ? "Open tynx with this account on another device."
      : "Choose where to play. You can control playback from any connected device.";
    list.innerHTML = room.devices.map((device, index) => {
      const current = device.id === room.owner;
      const duplicate = room.devices.filter(item => item.name === device.name).length > 1;
      const title = device.name + (duplicate ? " " + (index + 1) : "");
      return `<button type="button" class="device-option" data-output="${device.id}"
        ${current || room.moving ? "disabled" : ""} aria-pressed="${current}">
        ${ic("devices")}<span><strong>${esc(title)}</strong>
        <small>${device.id === room.self ? "This device" : "Connected"}</small></span>
        ${current ? ic("sound") : ic("forward")}</button>`;
    }).join("");
  }

  function queueInfo(id = cur) {
    if (restoredLibrary && restoredLibrary.tracks === playlistTracks) return restoredLibrary.info;
    if (playlistTracks) {
      const first = Math.max(0, playlistTracks.indexOf(id));
      const tracks = playlistTracks.slice(first, first + 512);
      tracks.push(...playlistTracks.slice(0, Math.min(first, 512 - tracks.length)));
      return { source: "tracks", tracks };
    }
    const filters = playlistChannel ? playlistFilters.get(playlistChannel) : {
      query: $("#q").value, sort: S.sort, favOnly: S.favOnly,
    };
    return {
      source: playlistChannel ? "playlist" : "library", channel: playlistChannel || "",
      query: (filters?.query || "").slice(0, 512), sort: filters?.sort || "new", favOnly: !!filters?.favOnly,
    };
  }

  function restoreQueue(info) {
    playlistTracks = playlistChannel = channelQueue = nextPick = null;
    restoredLibrary = null;
    if (!info) return;
    if (info.source === "tracks") {
      playlistTracks = info.tracks.filter(playable);
    } else if (info.source === "playlist") {
      playlistChannel = info.channel;
      playlistFilters.set(info.channel, { query: info.query, sort: info.sort, favOnly: info.favOnly });
    } else {
      const enabled = new Set(activeChannels());
      const available = T.filter(t => enabled.has(t.channel) && !isBlacklisted(t));
      playlistTracks = filterTracks(available, info).map(t => t.id);
      restoredLibrary = { tracks: playlistTracks, info };
    }
  }

  function snapshot() {
    const duration = Number.isFinite(au.duration) ? au.duration : durationOf(currentTrack);
    return {
      track: cur, position: au.currentTime, duration, playing: !au.paused && !au.ended && !au.error,
      needsTap,
      buffering: !au.paused && (au.seeking || au.readyState < HTMLMediaElement.HAVE_FUTURE_DATA),
      volume: S.vol, muted, shuffle: S.shuf, repeat: S.rep,
      next: queuedNext || (S.rep ? null : nextPick),
    };
  }

  function publish() {
    if (!room || remote() || room.moving || room.devices.length < 2 || publishTimer) return;
    // Coalesce bursts of media events and slider changes. Correct the remote clock periodically.
    const delay = Math.max(0, 110 - (performance.now() - lastSentAt));
    publishTimer = setTimeout(() => {
      publishTimer = null;
      if (!room || remote() || room.moving || room.devices.length < 2) return;
      const state = snapshot();
      const encoded = JSON.stringify(state);
      if (encoded === lastSent) return;
      lastSent = encoded;
      lastSentAt = performance.now();
      send({ type: "state", state });
    }, delay);
  }

  function position() {
    const elapsed = remoteState.playing && !remoteState.buffering ? (performance.now() - receivedAt) / 1000 : 0;
    return Math.min(remoteState.duration || Infinity, remoteState.position + elapsed);
  }

  function progress() {
    if (!remoteState || document.hidden) return;
    const time = position();
    if (!drag && !sliderTimers.has("seek")) {
      $("#cu").textContent = fmt(time);
      setRange($("#seek"), remoteState.duration ? 1000 * time / remoteState.duration : 0);
    }
    updateLyricLine(time);
  }

  function showPlaying(playing, buffering = false) {
    updateSharedNext();
    document.body.classList.toggle("playing", playing);
    $("#pp").classList.toggle("buf", buffering);
    $("#pp").innerHTML = ic(playing ? "pause" : "play");
    $("#pp").setAttribute("aria-label", playing ? "Pause" : "Play");
  }

  function mirror(state) {
    const previous = remoteState;
    if (state.needsTap && !previous?.needsTap) toast("Press Play on " + output().name + " to start listening.", 6000);
    remoteState = state;
    receivedAt = performance.now();
    clearInterval(tick);
    if (state.playing && !state.buffering && !document.hidden) tick = setInterval(progress, 250);
    const track = playable(state.track);
    if (track && (cur !== track.id || currentTrack !== track)) {
      cur = track.id;
      deck(track);
    } else if (!track && currentTrack) clearPlayer();
    if (track && previous?.next !== state.next) renderNext();
    if (track && previous?.duration !== state.duration) refreshLyrics();
    $("#du").textContent = durationLabel(state.duration);
    showPlaying(state.playing, state.buffering);
    if (!sliderTimers.has("volume")) showVolume(state.volume, state.muted);
    $("#shuf").setAttribute("aria-pressed", state.shuffle);
    $("#rep").setAttribute("aria-pressed", state.repeat);
    progress();
  }

  function silence() {
    cancelTrackWait();
    stopListening(au);
    finishFade();
    A.forEach(releaseAudio);
    pre = null;
  }

  function resetMirror() {
    clearInterval(tick);
    for (const timer of sliderTimers.values()) clearTimeout(timer);
    sliderTimers.clear();
    remoteState = null;
    showVolume(S.vol, muted);
    $("#shuf").setAttribute("aria-pressed", S.shuf);
    $("#rep").setAttribute("aria-pressed", S.rep);
    showPlaying(!au.paused);
  }

  function receiveHandoff(message) {
    const state = message.state;
    if (lastTrackList === undefined) {
      waitingForCatalog = message;
      return;
    }
    if (state.track && !playable(state.track)) {
      clearPlayer();
      toast("This track is unavailable on this device.");
      return;
    }
    restoreQueue(message.queue);
    hist = message.history.filter(playable);
    queuedNext = playable(message.queued)?.id || null;
    S.shuf = state.shuffle;
    S.rep = state.repeat;
    setToggle("#shuf", "shuf");
    setToggle("#rep", "rep");
    muted = state.muted;
    for (const audio of A) audio.muted = muted;
    setVol(state.volume);
    if (state.track) {
      play(state.track, true, state);
      nextPick = state.next;
      renderNext();
    }
  }

  function presence(message) {
    const wasRemote = remote();
    const previousOwner = room?.owner;
    room = message;
    lastSent = null;
    failed = false;
    attempts = 0;
    clearTimeout(moveTimer);
    if (room.moving) {
      moveTimer = setTimeout(() => send({ type: "control", action: "refresh" }), 8500);
    }
    if (remote()) {
      needsTap = false;
      if (!wasRemote) silence();
      if (room.handoff) mirror(room.handoff.state);
      else if (room.owner !== previousOwner) showPlaying(false);
    } else {
      if (wasRemote) resetMirror();
      if (room.handoff) receiveHandoff(room.handoff);
      else if (!room.moving) publish();
    }
    if (room.handoff) {
      dialog.close();
      delete room.handoff;
    }
    display();
  }

  function receive({ data }) {
    const event = JSON.parse(data);
    if (event.type === "devices") return presence(event);
    if (event.type === "state") {
      if (remote()) mirror(event.state);
      return;
    }
    if (remote() || !room) return;
    if (event.type === "stop") {
      // Snapshot before pausing. The server grants the new output only after this acknowledgement.
      const state = snapshot();
      cancelTrackWait();
      finishFade();
      au.pause();
      send({ type: "stopped", token: event.token, state, queue: queueInfo(),
        history: hist.slice(-32), queued: queuedNext });
      return;
    }
    if (room.moving) return;
    if (event.type === "select") {
      if (!playable(event.track)) return toast("Track unavailable. Refresh your library.");
      restoreQueue(event.queue);
      play(event.track);
    } else if (event.type === "queue") {
      if (playable(event.track)) {
        queuedNext = queuedNext === event.track ? null : event.track;
        renderNext();
      }
    } else if (event.type === "volume") changeVolume(event.value);
    else if (event.type === "seek") seekTo(au.duration * event.value);
    else if (event.type === "control") {
      switch (event.action) {
        case "play": if (au.paused) toggle(); break;
        case "pause": au.pause(); break;
        case "next": step(1); break;
        case "previous": step(-1); break;
        case "shuffle": $("#shuf").click(); break;
        case "repeat": $("#rep").click(); break;
        case "mute": $("#mute").click(); break;
        case "refresh": lastSent = null; break;
      }
    }
    publish();
  }

  function disconnect() {
    clearTimeout(reconnect);
    clearTimeout(moveTimer);
    clearTimeout(publishTimer);
    publishTimer = null;
    waitingForCatalog = null;
    if (socket) {
      socket.onclose = socket.onmessage = null;
      socket.close();
      socket = null;
    }
    if (remote()) resetMirror();
    room = null;
    restoredLibrary = null;
    display();
  }

  function connect() {
    display();
    if (!account || socket || !navigator.onLine || !window.WebSocket) return;
    clearTimeout(reconnect);
    const url = new URL("/api/devices", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.search = new URLSearchParams({ listener: account.id, name });
    socket = new WebSocket(url);
    socket.onmessage = receive;
    socket.onclose = () => {
      if (room?.devices.length > 1 && !remote()) {
        finishFade();
        au.pause();
      }
      failed = true;
      disconnect();
      if (account && navigator.onLine) {
        reconnect = setTimeout(connect, Math.min(60000, 1500 * 2 ** attempts++) + Math.random() * 1000);
      }
    };
  }

  function command(message) {
    if (room?.moving) return true;
    if (!remote()) return false;
    send(message);
    return true;
  }

  function adjust(type, value) {
    if (room?.moving) return true;
    if (!remote()) return false;
    const level = Math.min(1, Math.max(0, value));
    if (type === "volume") showVolume(level, false);
    // Keep only the most recent slider value in each transmission window.
    if (!sliderTimers.has(type)) {
      sliderTimers.set(type, setTimeout(() => {
        sliderTimers.delete(type);
        const input = $(type === "volume" ? "#vol" : "#seek");
        command({ type, value: input.valueAsNumber / Number(input.max) });
      }, 100));
    }
    return true;
  }

  button.onclick = () => {
    display();
    dialog.showModal();
  };
  retry.onclick = connect;
  list.onclick = ({ target }) => {
    const option = target.closest("[data-output]");
    if (!option || !room || room.moving || option.disabled) return;
    if (option.dataset.output === room.self) {
      // Use the selecting gesture to unlock playback on mobile browsers.
      initAudio();
      ctx?.resume();
      unlock();
      au.src = SILENT;
      au.play().catch(() => {});
    }
    send({ type: "move", target: option.dataset.output });
  };

  for (const audio of A) {
    audio.addEventListener("playing", () => { if (audio === au) needsTap = false; });
    for (const event of ["play", "playing", "pause", "waiting", "seeked", "durationchange", "error", "ended"]) {
      audio.addEventListener(event, () => { if (audio === au) publish(); });
    }
    audio.addEventListener("timeupdate", () => {
      if (audio === au && !audio.paused && performance.now() - lastSentAt > 12000) publish();
    });
  }
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", connect);
  window.addEventListener("online", connect);
  document.addEventListener("visibilitychange", () => {
    clearInterval(tick);
    if (document.hidden) return;
    connect();
    if (remoteState) {
      progress();
      command({ type: "control", action: "refresh" });
    } else publish();
  });

  return {
    connect, disconnect, remote, position, publish, adjust,
    blocked() {
      needsTap = true;
      toast("Press Play on this device to start listening.", 6000);
      publish();
    },
    control: action => command({ type: "control", action }),
    select: track => (remote() || room?.moving) && command({ type: "select", track, queue: queueInfo(track) }),
    queue: track => command({ type: "queue", track }),
    catalogReady() {
      if (waitingForCatalog && !remote()) receiveHandoff(waitingForCatalog);
      if (remoteState && remote()) mirror({ ...remoteState, position: position() });
      waitingForCatalog = null;
      publish();
    },
  };
})();
