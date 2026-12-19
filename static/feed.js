function rankFeed(tracks, publicIds, follows, topPlays, isBlacklisted) {
  const plays = new Map((topPlays || []).map(({ key, plays: count }, index) => [key, [index, count]]));
  const ranked = tracks.filter((track) => publicIds.has(track.channel) && !isBlacklisted(track)).sort((a, b) => {
    const familiar = Number(follows.has(b.channel)) - Number(follows.has(a.channel));
    if (familiar) return familiar;
    const left = plays.get(a.id), right = plays.get(b.id);
    if (left && right) return left[0] - right[0];
    return left ? -1 : right ? 1 : b.date.localeCompare(a.date);
  });
  // Alternate channels so one prolific playlist doesn't fill the feed.
  const queues = new Map();
  for (const track of ranked) {
    if (!queues.has(track.channel)) queues.set(track.channel, []);
    queues.get(track.channel).push(track);
  }
  const mixed = [];
  // Read one round at a time without copying or shifting the remaining tracks.
  for (let round = 0; queues.size; round++) {
    for (const [channel, queue] of queues) {
      mixed.push(queue[round]);
      if (round + 1 === queue.length) queues.delete(channel);
    }
  }
  return { mixed, plays };
}

// Build the same groups for guests and members, independently of follows and listening history.
function publicPlaylists(tracks, channelInfo, managed) {
  const groups = new Map();
  function add(kind, label, track) {
    const name = label.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!name || name.length > 80 || /^(?:<unknown>|unknown(?: artist)?|various artists|other|none|n\/a|\d+)$/i.test(name)
        || /https?:|@|www\./i.test(name)) return;
    const id = kind + "-" + encodeURIComponent(name.toLowerCase());
    if (!groups.has(id)) groups.set(id, { id, kind, name, tracks: [] });
    const group = groups.get(id);
    if (group.tracks.at(-1) !== track) group.tracks.push(track);
  }
  for (const track of tracks) {
    const channel = channelInfo.get(track.channel);
    if (!channel || (managed ? channel.visibility !== "public" : channel.visibility === "private") || track.ready === false) continue;
    const credits = track.artist.replace(/\s*\((?:feat\.?|ft\.?)\s+([^)]*)\)/gi, ", $1");
    for (const artist of credits.split(/[,،;]|\s+(?:&|x|×|and|feat\.?|ft\.?|featuring)\s+/i)) add("artist", artist, track);
    for (const genre of (track.genre || "").split(/[,;]|\s+\/\s+/)) add("genre", genre, track);
    const year = track.release_year;
    if (Number.isInteger(year) && year >= 1900 && year <= new Date().getFullYear()) {
      add("decade", Math.floor(year / 10) * 10 + "s", track);
    }
    const title = track.title;
    if (/\bremix(?:es)?\b|ریمیکس/i.test(title)) add("mix", "Remixes", track);
    if (/\bslowed\b/i.test(title)) add("mix", "Slowed", track);
    if (/\bacoustic\b/i.test(title)) add("mix", "Acoustic", track);
    if (/\binstrumental\b|بی کلام/i.test(title)) add("mix", "Instrumentals", track);
  }
  return new Map([...groups].filter(([, group]) => group.tracks.length >= 2)
    .sort(([, a], [, b]) => b.tracks.length - a.tracks.length || a.id.localeCompare(b.id, "en")));
}
