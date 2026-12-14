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
  for (const track of ranked) queues.set(track.channel, [...(queues.get(track.channel) || []), track]);
  const mixed = [];
  while (mixed.length < ranked.length) {
    for (const queue of queues.values()) if (queue.length) mixed.push(queue.shift());
  }
  return { mixed, plays };
}
