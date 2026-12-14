const scene = document.querySelector('.scene');
const stage = document.querySelector('.stage');
const singles = document.querySelector('.singles');
const follower = document.querySelector('.following');
const statusLine = document.querySelector('.pick-status');
const managed = document.body.dataset.catalog === 'catalog';
const picks = [];
let selected = 0;
let heroPassed = false;

function guestValue(key, fallback) {
  try { return JSON.parse(localStorage.getItem('tw_' + key)) ?? fallback; }
  catch { return fallback; }
}

async function json(path) {
  const response = await fetch('/api/' + path, {cache:'no-store', headers:{'X-TTV-Request':'1'}});
  if (!response.ok) throw new Error('Catalog unavailable');
  return response.json();
}

async function loadPicks() {
  const [data, account, top] = await Promise.all([
    json(document.body.dataset.catalog), managed ? json('account') : null, managed ? json('top').catch(() => []) : [],
  ]);
  if (managed && data.listener !== (account.user?.id ?? null)) throw new Error('Listener changed');
  const tracks = (managed ? data.tracks : data).map(t => ({...t, numericId:t.id, id:t.channel + ':' + t.id}));
  const publicIds = new Set(managed ? data.channels.filter(c => c.visibility !== 'private').map(c => c.id) : tracks.map(t => t.channel));
  const follows = account?.user ? new Map(data.follows.map(f => [f.channel_id, f.selected])) : new Map(guestValue('follows', []));
  const blocked = account?.user ? account.blacklist : guestValue('blacklist', []);
  const blockedTracks = new Set(blocked.filter(b => b.kind === 'track').map(b => b.key));
  const blockedArtists = new Set(blocked.filter(b => b.kind === 'artist').map(b => b.key));
  const isBlocked = t => blockedTracks.has(t.id) || blockedArtists.has(t.artist.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim().slice(0,500));
  const pool = rankFeed(tracks, publicIds, follows, top, isBlocked).mixed.filter(t => t.ready !== false).slice(0,12);
  while (pool.length) {
    const [t] = pool.splice(Math.floor(Math.random() * pool.length), 1);
    const link = '/listen?track=' + encodeURIComponent(t.id) + '#library';
    const cover = t.cover ? '/api/' + (managed ? 'media/' : '') + 'cover/' + t.numericId + '?channel=' + encodeURIComponent(t.channel) : '';
    picks.push({...t, link, cover});
  }
  showCollection();
}

const papers = [
  'repeating-linear-gradient(123deg,#46368e 0 9%,#b7b2fc 9% 12%)',
  'repeating-radial-gradient(ellipse at 2% 100%,#b8e4a9 0 8%,#244c48 8% 12%)',
  'linear-gradient(47deg,#d14f27 0 44%,#ffb19b 44% 63%,#432631 63%)',
  'repeating-conic-gradient(from 25deg at 65% 40%,#547ba1 0 18deg,#e3d8b8 18deg 34deg)',
];
const releases = [];
function showCollection() {
  picks.forEach((track, i) => {
    const sleeve = document.createElement('div');
    sleeve.className = 'release';
    const paper = papers[i % papers.length];
    track.art = track.cover ? 'url("' + track.cover + '") center/cover,' + paper : paper;
    sleeve.style.setProperty('--art', track.art);
    const disc = document.createElement('div');
    disc.className = 'vinyl-disc';
    const jacket = document.createElement('div');
    jacket.className = 'jacket-print';
    const artist = document.createElement('span');
    artist.className = 'print-artist';
    artist.textContent = track.artist;
    const title = document.createElement('b');
    title.className = 'print-title';
    title.textContent = track.title;
    jacket.append(artist, title);
    sleeve.append(disc, jacket);
    scene.append(sleeve);
    releases.push({sleeve, disc});
    if (i < 3) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = track.title;
      button.addEventListener('click', () => selectRecord(i));
      singles.append(button);
    }
  });
  statusLine.hidden = picks.length > 0;
  statusLine.textContent = picks.length ? '' : 'No playable recommendations yet.';
  if (picks.length) selectRecord(0);
}
function selectRecord(i) {
  selected = i;
  const track = picks[i];
  [...singles.children].forEach((button, index) => button.setAttribute('aria-pressed', String(index === i)));
  document.querySelector('.caption-artist').textContent = track.artist;
  document.querySelector('.caption-title').textContent = track.title;
  const link = document.querySelector('.chosen-link');
  link.href = follower.href = track.link;
  link.textContent = 'Open selected track ↗';
  follower.querySelector('.following-text').textContent = track.title;
  follower.setAttribute('aria-label', 'Open ' + track.title + ' in the player');
  follower.style.setProperty('--art', track.art);
  document.querySelector('.runout').style.setProperty('--art', track.art);
  follower.hidden = !heroPassed;
  schedule();
}

// Layout coordinates are relative to the stage. Each jacket keeps its identity
// through the scattered opening, the rotating rack, and the channel wall.
const scatter = [
  [.44,.56,.235,-10], [.11,.43,.105,-26], [.87,.53,.105,18], [.65,.06,.085,28],
  [.97,.82,.09,-18], [.24,.76,.072,17], [.63,.78,.073,-28], [.008,.75,.084,27],
  [.63,.32,.068,-15], [.31,.03,.066,-18], [.986,.32,.053,21], [.13,.97,.061,-31],
];
const chapters = [...document.querySelectorAll('.chapter')];
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let frame = 0;
let pointerX = 0;
let pointerY = 0;
let currentX = 0;
let currentY = 0;
const clamp = n => Math.min(1,Math.max(0,n));
const smooth = n => { const t = clamp(n); return t*t*(3-2*t); };
const mix = (a,b,t) => a+(b-a)*t;

function draw(time) {
  frame = 0;
  if (!releases.length) return;
  const w = stage.clientWidth, h = stage.clientHeight, mobile = w <= 700;
  const first = chapters[0].getBoundingClientRect();
  const second = chapters[1].getBoundingClientRect();
  const third = chapters[2].getBoundingClientRect();
  // On reduced motion, cut between complete compositions as each chapter arrives.
  const blend = motion.matches ? n => Number(n >= .5) : smooth;
  const toRack = blend((h*.5-second.top)/(first.height || 1)+.46);
  const toWall = blend((h*.5-third.top)/(second.height || 1)+.46);
  currentX = mix(currentX,pointerX,.06);
  currentY = mix(currentY,pointerY,.06);
  const idle = motion.matches ? 0 : time/1000;
  const activeStage = first.top < h && third.bottom > 0;
  const count = releases.length;
  const stageTop = stage.getBoundingClientRect().top;
  const protectedCopy = [...document.querySelectorAll('.lead-caption,.hero-notes,.catalog-copy,.library-copy')]
    .map(el => el.getBoundingClientRect())
    .filter(r => r.bottom > 0 && r.top < h);
  for (let i=0; i<count; i++) {
    const slot = (i-selected+count)%count;
    const [sx,sy,ss,tilt] = scatter[slot];
    const front = slot === 0;
    const phase = slot*2.39;
    const drift = motion.matches ? 0 : Math.sin(idle*.50+phase);
    const startX = mobile && front ? .45 : sx;
    const startY = mobile ? (front ? .59 : .34 + sy*.46) : sy;
    const startSize = mobile ? (front ? .39 : ss*1.25)*w : Math.min(ss*w,ss*h*1.8);
    const angle = slot*Math.PI*2/count + (motion.matches ? 0 : .46*Math.sin(idle*.22)) + (1-toRack)*2.1-toWall*2.7;
    const depth = (1+Math.cos(angle))/2;
    const ringX = mobile ? .49 : .70;
    const ringY = mobile ? .30 : .50;
    const rackX = (ringX + Math.sin(angle)*(mobile?.33:.19))*w;
    const rackY = (ringY + (depth-.5)*(mobile?.10:.16))*h;
    const rackSize = Math.min(w*(mobile?.25:.14),h*.29)*(.64+.46*depth);
    const col = slot%3, row = Math.floor(slot/3);
    const tile = Math.min(w*(mobile?.29:.153),h*(mobile?.119:.235));
    const wallX = (mobile?.50:.26)*w + ((col-1)*1.12+(row-1.5)*.24)*tile;
    const wallY = (mobile?.31:.48)*h + ((row-1.5)*.85-(col-1)*.27)*tile;
    const x = mix(mix(startX*w + drift*5 + currentX*(front?7:13),rackX,toRack),wallX,toWall);
    const y = mix(mix(startY*h + drift*6 + currentY*9,rackY,toRack),wallY,toWall);
    const size = mix(mix(startSize,rackSize,toRack),tile,toWall);
    const rz = mix(mix(tilt+drift*2,Math.sin(angle)*9,toRack),-14,toWall);
    const ry = mix(mix(front?-15:tilt,Math.sin(angle)*70,toRack),-9,toWall);
    const rx = mix(mix(front?9:tilt*.3,-8,toRack),30,toWall);
    const {sleeve,disc} = releases[i];
    // Give passing words a clear reading area even between the settled layouts.
    let opacity = 1;
    for (const r of protectedCopy) {
      const dx = Math.max(r.left - x, x - r.right, 0);
      const dy = Math.max(r.top - (y + stageTop), y + stageTop - r.bottom, 0);
      const clearance = Math.max(dx,dy) / size;
      opacity = Math.min(opacity, .09 + .91*smooth((clearance-.31)/.36));
    }
    sleeve.style.opacity = opacity;
    sleeve.style.transform = `translate3d(${x-120}px,${y-120}px,0) perspective(1000px) rotateZ(${rz}deg) rotateY(${ry}deg) rotateX(${rx}deg) scale(${size/240})`;
    sleeve.style.zIndex = Math.round(mix(mix(front?90:10,15+depth*65,toRack),row+2,toWall));
    const pull = mix(mix(front?52:18,front?30:4,toRack),8,toWall);
    disc.style.transform = `translateX(${pull}%) rotate(${(idle*5+toRack*75+toWall*90)%360}deg)`;
  }
  if (activeStage && !motion.matches && !document.hidden) schedule();
}
function schedule() { if (!frame) frame = requestAnimationFrame(draw); }
stage.parentElement.addEventListener('pointermove', e => {
  if (motion.matches || e.pointerType !== 'mouse') return;
  pointerX = (e.clientX/innerWidth-.5)*2;
  pointerY = (e.clientY/innerHeight-.5)*2;
});
stage.parentElement.addEventListener('pointerleave', () => {pointerX = pointerY = 0;});
addEventListener('scroll',schedule,{passive:true});
addEventListener('resize',schedule);
motion.addEventListener('change',()=>{pointerX=pointerY=currentX=currentY=0;schedule();});
document.addEventListener('visibilitychange',schedule);
new IntersectionObserver(([entry]) => {
  heroPassed = entry.boundingClientRect.bottom < 1;
  follower.hidden = !heroPassed || !picks.length;
}).observe(chapters[0]);
loadPicks().catch(() => { statusLine.textContent = 'For You is currently unavailable.'; });
