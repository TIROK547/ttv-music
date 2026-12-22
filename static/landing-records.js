const scene = document.querySelector('.scene');
const stage = document.querySelector('.stage');
const headline = document.querySelector('.hero h1');
const rack = document.querySelector('.picks');
const singles = document.querySelector('.singles');
const follower = document.querySelector('.following');
const footerRecord = document.querySelector('.footer-record');
const statusLine = document.querySelector('.pick-status');
const managed = document.body.dataset.catalog === 'catalog';
const picks = [];
let recordSpacing = 1;
let selected = -1;
let rotation = 0;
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
  const tracks = (managed ? data.tracks : data).map(t => ({
    artist:t.artist, title:t.title, channel:t.channel, date:t.date, ready:t.ready,
    cover:t.cover, numericId:t.id, id:t.channel + ':' + t.id,
  }));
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
  // Keep the three picks in order, leaving up to two other sleeves between stops.
  recordSpacing = Math.max(1, Math.min(3, Math.round(picks.length / 3)));
  const recommendations = picks.slice(0, 3);
  recommendations.forEach((track, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = track.title;
    button.addEventListener('click', () => scrollToRecord(i));
    singles.append(button);
  });
  for (let i = recommendations.length - 1; i > 0; i--) {
    const slot = i * recordSpacing;
    [picks[i], picks[slot]] = [picks[slot], picks[i]];
  }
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
  });
  statusLine.hidden = picks.length > 0;
  statusLine.textContent = picks.length ? '' : 'No playable recommendations yet.';
  rack.style.setProperty('--steps', Math.max(0, singles.childElementCount - 1));
  if (picks.length) {
    document.querySelector('.caption-artist').textContent = picks[0].artist;
    document.querySelector('.caption-title').textContent = picks[0].title;
    schedule();
  }
}

// Each choice has a stop in the sticky section. Clicking moves the same
// scroll position as a wheel or swipe, so the two controls stay in sync.
function scrollToRecord(i) {
  const bounds = rack.getBoundingClientRect();
  const steps = singles.childElementCount - 1;
  const offset = steps ? (bounds.height - stage.clientHeight) * i / steps : 0;
  window.scrollTo({
    top: window.scrollY + bounds.top + offset,
    behavior: motion.matches ? 'instant' : 'smooth',
  });
}

function selectRecord(i) {
  if (selected === i) return;
  selected = i;
  const track = picks[i * recordSpacing];
  [...singles.children].forEach((button, index) => button.setAttribute('aria-pressed', String(index === i)));
  const link = document.querySelector('.chosen-link');
  link.href = follower.href = track.link;
  link.textContent = 'Open selected track ↗';
  follower.querySelector('.following-text').textContent = track.title;
  follower.setAttribute('aria-label', 'Open ' + track.title + ' in the player');
  follower.style.setProperty('--art', track.art);
  follower.hidden = !heroPassed;
  footerRecord.href = track.link;
  footerRecord.style.setProperty('--art', track.art);
  footerRecord.querySelector('strong').textContent = track.title;
  footerRecord.querySelector('.record-caption span').textContent = track.artist;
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

let layout;
let lastDraw = 0;

function measure() {
  const w = stage.clientWidth, h = stage.clientHeight;
  const mobile = w <= 700 && !(w > h && h <= 480);
  const first = chapters[0].getBoundingClientRect();
  const second = chapters[1].getBoundingClientRect();
  const third = chapters[2].getBoundingClientRect();
  // On reduced motion, cut between complete compositions as each chapter arrives.
  const blend = motion.matches ? n => Number(n >= .5) : smooth;
  const toRack = blend(1 - second.top / h);
  const toWall = blend(1 - third.top / h);
  const progress = clamp(-second.top / Math.max(1, second.height - h)) * (singles.childElementCount - 1);
  // Hold each cover at the front for part of its scroll interval.
  const stop = Math.floor(progress);
  const target = stop + blend((progress - stop - .12) / .76);
  const activeStage = first.top < h && third.bottom > 0;
  // Compress the scatter below the title when Safari's toolbars shorten the stage.
  const titleEnd = mobile ? headline.getBoundingClientRect().bottom - first.top : 0;
  const inset = mobile ? Math.max(0, titleEnd + 12 - .32 * h) : 0;
  return {w, h, mobile, inset, toRack, toWall, activeStage, target};
}

function draw(time) {
  frame = 0;
  if (!releases.length || document.hidden) return;
  // Only throttle ambient drift while the carousel is settled.
  const elapsed = time - lastDraw;
  if (layout && rotation === layout.target && elapsed < 1000/30 - 1) {
    requestDraw();
    return;
  }
  lastDraw = time;
  layout ??= measure();
  const {w, h, mobile, inset, toRack, toWall, activeStage, target} = layout;
  if (motion.matches || !toRack || toWall === 1 || Math.abs(target - rotation) < .001) {
    rotation = target;
  } else {
    // Keep intermediate sleeves visible even on long clicks or slower displays.
    const delta = (target - rotation) * (1 - Math.exp(-elapsed / 110));
    const maxStep = .4 / recordSpacing;
    rotation += Math.max(-maxStep, Math.min(delta, maxStep));
  }
  selectRecord(Math.round(rotation));
  if (!activeStage) return;
  const count = releases.length;
  const recordPosition = rotation * recordSpacing;
  currentX = mix(currentX,pointerX,.12);
  currentY = mix(currentY,pointerY,.12);
  const idle = motion.matches ? 0 : time/1000;
  for (let i=0; i<count; i++) {
    const [sx,sy,ss,tilt] = scatter[i];
    const front = i === 0;
    const phase = i*2.39;
    const drift = motion.matches ? 0 : Math.sin(idle*.50+phase);
    const startX = mobile && front ? .45 : sx;
    const startY = mobile ? (front ? .59 : .34 + sy*.46) : sy;
    const startSize = mobile ? Math.min((front ? .39 : ss*1.25)*w, (h-inset)*.52) : Math.min(ss*w,ss*h*1.8);
    // Spread the front pair apart before their stacking order switches.
    const phaseAngle = (i - recordPosition) * Math.PI * 2 / count;
    const angle = phaseAngle + .65 * Math.sin(phaseAngle) * Math.max(0, Math.cos(phaseAngle));
    const depth = (1+Math.cos(angle))/2;
    const focus = smooth(1 - Math.abs(i - recordPosition));
    const ringX = mobile ? .49 : .70;
    const ringY = mobile ? .30 : .50;
    const rackX = (ringX + Math.sin(angle)*(mobile?.33:.19))*w;
    const rackY = (ringY + (depth-.5)*(mobile?.10:.16))*h;
    const rackSize = Math.min(w*(mobile?.25:.14),h*(mobile?.17:.29))*(.64+.38*depth+.18*focus);
    const col = i%3, row = Math.floor(i/3);
    const tile = Math.min(w*(mobile?.245:.125),h*(mobile?.099:.19));
    const wallX = (mobile?.49:.29)*w + ((col-1)*1.16+(row-1.5)*.30)*tile;
    const wallY = (mobile?.34:.51)*h + ((row-1.5)*.99-(col-1)*.29)*tile;
    const x = mix(mix(startX*w + drift*5 + currentX*(front?7:13),rackX,toRack),wallX,toWall);
    const scatterY = startY*h + inset * clamp((.88-startY)/.56);
    const y = mix(mix(scatterY + drift*6 + currentY*9,rackY,toRack),wallY,toWall);
    const size = mix(mix(startSize,rackSize,toRack),tile,toWall);
    const rz = mix(mix(tilt+drift*2,Math.sin(angle)*9,toRack),-14,toWall);
    const ry = mix(mix(front?-15:tilt,Math.sin(angle)*70,toRack),-9,toWall);
    const rx = mix(mix(front?9:tilt*.3,-8,toRack),30,toWall);
    const {sleeve,disc} = releases[i];
    sleeve.style.transform = `translate3d(${x-120}px,${y-120}px,0) perspective(1000px) rotateZ(${rz}deg) rotateY(${ry}deg) rotateX(${rx}deg) scale(${size/240})`;
    sleeve.style.zIndex = Math.round(depth * 1000);
    const pull = mix(mix(front?52:18,4+26*focus,toRack),8,toWall);
    const spin = front ? idle*5 : 0;
    disc.style.transform = `translateX(${pull}%) rotate(${(spin+toRack*75+toWall*90)%360}deg)`;
  }
  if (!motion.matches && toWall < 1) requestDraw();
}
function requestDraw() { if (!frame) frame = requestAnimationFrame(draw); }
function schedule() {
  layout = null;
  requestDraw();
}
const resizeObserver = new ResizeObserver(schedule);
for (const el of [stage, headline, ...chapters]) resizeObserver.observe(el);
stage.parentElement.addEventListener('pointermove', e => {
  if (motion.matches || e.pointerType !== 'mouse') return;
  pointerX = (e.clientX/innerWidth-.5)*2;
  pointerY = (e.clientY/innerHeight-.5)*2;
});
stage.parentElement.addEventListener('pointerleave', () => {pointerX = pointerY = 0;});
addEventListener('scroll',schedule,{passive:true});
addEventListener('resize',schedule);
addEventListener('pageshow',schedule);
window.visualViewport?.addEventListener('resize', schedule);
motion.addEventListener('change',()=>{pointerX=pointerY=currentX=currentY=0;schedule();});
document.addEventListener('visibilitychange',schedule);
new IntersectionObserver(([entry]) => {
  heroPassed = entry.boundingClientRect.bottom < 1;
  follower.hidden = !heroPassed || !picks.length;
}).observe(chapters[0]);
loadPicks().catch(() => {
  rack.style.setProperty('--steps', 0);
  statusLine.textContent = 'For You is currently unavailable.';
});
