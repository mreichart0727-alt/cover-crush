// Room + race logic for Cover Crush. One Room per Discord activity instance.

const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const BLANK = '2a96cbd8b46e442fc41c2b86b821562f';   // Last.fm's "no art" placeholder
const EXTRA = /\s*[\(\[][^\)\]]*(edition|remaster|deluxe|version|expanded|anniversary|bonus|explicit|mono|stereo|reissue)[^\)\]]*[\)\]]/gi;

const COUNTDOWN_MS = 3500;
const REVEAL_MS = 7000;
const MAX_SHARP = 3, SHARP_COST = 100;
const ORDER_BONUS = [300, 150, 75];

// Cover link the client loads: path-style for Last.fm's CDN, query-style fallback otherwise.
export function coverPath(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'lastfm.freetls.fastly.net') {
      const ext = (u.pathname.match(/\.(\w+)$/) || [, 'png'])[1];
      return '/api/cover/' + Buffer.from(u.pathname).toString('base64url') + '.' + ext;
    }
  } catch {}
  return '/api/img?u=' + encodeURIComponent(url);
}

export const clean = s => s.replace(EXTRA, '').trim();
export const norm = s => clean(s).toLowerCase()
  .replace(/\s*-\s*(single|ep|remaster(ed)?.*|deluxe.*)$/, '')
  .replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
const isChar = c => /[\p{L}\p{N}]/u.test(c);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function jumble(title) {
  const words = clean(title).toUpperCase().split(/\s+/).filter(Boolean);
  const mix = w => {
    const idx = [...w].map((c, i) => isChar(c) ? i : -1).filter(i => i >= 0);
    if (idx.length < 2 || new Set(idx.map(i => [...w][i])).size < 2) return w;
    const chars = [...w];
    for (let t = 0; t < 12; t++) {
      const L = shuffle(idx.map(i => chars[i])), out = [...chars];
      idx.forEach((i, k) => out[i] = L[k]);
      if (out.join('') !== w) return out.join('');
    }
    return w;
  };
  let out = words.map(mix);
  if (words.length > 1 && out.join(' ') === words.join(' ')) out = shuffle(out);
  return out;
}

export async function fetchTopAlbums(apiKey, user, period, limit) {
  const u = `${LASTFM}?method=user.gettopalbums&user=${encodeURIComponent(user)}&period=${period}&limit=${limit}&api_key=${apiKey}&format=json`;
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  if (j.error) throw new Error(j.message || 'Last.fm error ' + j.error);
  return (j.topalbums?.album || []).map(a => ({
    name: a.name,
    artist: a.artist?.name || '',
    plays: +a.playcount || 0,
    img: (a.image?.find(i => i.size === 'extralarge') || {})['#text'] || ''
  })).filter(a => a.name && a.img && !a.img.includes(BLANK));
}

// Genre crates: the top albums Last.fm listeners have tagged with a genre.
export async function fetchTagAlbums(apiKey, tag, limit) {
  const u = `${LASTFM}?method=tag.gettopalbums&tag=${encodeURIComponent(tag)}&limit=${limit}&api_key=${apiKey}&format=json`;
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  if (j.error) throw new Error(j.message || 'Last.fm error ' + j.error);
  return (j.albums?.album || []).map(a => ({
    name: a.name,
    artist: a.artist?.name || '',
    plays: 0,
    img: (a.image?.find(i => i.size === 'extralarge') || {})['#text'] || ''
  })).filter(a => a.name && a.img && !a.img.includes(BLANK));
}
export const cleanTag = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const TAG_OK = /^[\p{L}\p{N} &'.+\/-]{1,40}$/u;

// Clue card: genre tags, sound-alike artists, track count, global listeners.
// Anything that mentions the album or artist name is filtered out.
const JUNK_TAGS = /^(albums? i own|seen live|favou?rites?|favorite albums?|my albums|vinyl|\d{4}s?|\d{2}s|best of .*|owned|cd|albums?)$/i;
async function lfm(apiKey, params) {
  const r = await fetch(`${LASTFM}?${new URLSearchParams({ ...params, api_key: apiKey, format: 'json', autocorrect: '1' })}`, { signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  if (j.error) throw new Error(j.message);
  return j;
}
const arr = x => Array.isArray(x) ? x : x ? [x] : [];

export async function fetchClues(apiKey, a) {
  const [al, ar] = await Promise.allSettled([
    lfm(apiKey, { method: 'album.getinfo', artist: a.artist, album: a.name }),
    lfm(apiKey, { method: 'artist.getinfo', artist: a.artist })
  ]);
  const album = al.value?.album, artist = ar.value?.artist;
  const banned = [norm(a.artist), norm(a.name)].filter(s => s.length > 2);
  const safe = s => { const n = norm(s); return n && !banned.some(b => n.includes(b) || b.includes(n)); };
  const tags = [...new Set([...arr(album?.tags?.tag), ...arr(artist?.tags?.tag)]
    .map(t => String(t.name || '').toLowerCase().trim())
    .filter(t => t && t.length < 28 && !JUNK_TAGS.test(t) && safe(t)))].slice(0, 4);
  const similar = arr(artist?.similar?.artist).map(s => s.name).filter(safe).slice(0, 3);
  const tracks = arr(album?.tracks?.track).length || null;
  const listeners = +album?.listeners || null;
  return { tags, similar, tracks, listeners };
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } }
  }));
  return out;
}

// Cover bytes are fetched by the server and sent to players over the WebSocket,
// so the Activity never makes an image request that Discord's proxy could block.
// Last.fm's image CDN has used several hostnames (lastfm.freetls.fastly.net,
// lastfm-img.freetls.fastly.net, lastfm-img2.akamaized.net, ...): allow that family only.
export const isLastfmImageHost = h =>
  /^lastfm[\w-]*\.(freetls\.fastly\.net|akamaized\.net)$/.test(h) || /(^|\.)last\.fm$/.test(h);
export async function fetchCover(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !isLastfmImageHost(u.hostname)) throw new Error('bad host ' + u.hostname);
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !type.startsWith('image/')) throw new Error('bad image');
  return { mime: type, b64: Buffer.from(await r.arrayBuffer()).toString('base64') };
}

// Remembers each player's Last.fm username across relaunches (in memory).
export const savedLastfm = new Map();

// Albums each Last.fm user has already seen recently (in memory), so the
// next games favour covers nobody has played yet.
const recentByUser = new Map();
const RECENT_MAX = 400;
const albumKey = a => norm(a.name) + '|' + norm(a.artist);
function markPlayed(users, albums) {
  for (const u of users) {
    const list = recentByUser.get(u) || [];
    for (const a of albums) { const k = albumKey(a); const i = list.indexOf(k); if (i >= 0) list.splice(i, 1); list.push(k); }
    recentByUser.set(u, list.slice(-RECENT_MAX));
  }
}
// Higher = played more recently by someone in the room; -1 = never seen.
function recency(users, a) {
  const k = albumKey(a); let best = -1;
  for (const u of users) { const i = (recentByUser.get(u) || []).indexOf(k); if (i > best) best = i; }
  return best;
}

// Pick n albums: unseen first, max one album per artist, and in a mix each
// player's crate gets an even share.
export function pickAlbums(all, n, users = [], owners = []) {
  const fresh = shuffle(all.filter(a => recency(users, a) < 0));
  const seen = shuffle(all.filter(a => recency(users, a) >= 0)).sort((x, y) => recency(users, x) - recency(users, y));
  const order = [...fresh, ...seen];
  if (owners.length > 1) {
    const lanes = owners.map(o => order.filter(a => a.owners[0] === o || (a.owners.includes(o) && !owners.includes(a.owners[0]))));
    const used = new Set(); const rr = [];
    for (let i = 0; rr.length < order.length && i < order.length; i++)
      for (const lane of lanes) { const a = lane[i]; if (a && !used.has(a)) { used.add(a); rr.push(a); } }
    for (const a of order) if (!used.has(a)) rr.push(a);
    order.splice(0, order.length, ...rr);
  }
  const out = [], artists = new Map();
  for (const cap of [1, 2, Infinity]) {
    for (const a of order) {
      if (out.length >= n) break;
      if (out.includes(a)) continue;
      const k = norm(a.artist), c = artists.get(k) || 0;
      if (c < cap) { out.push(a); artists.set(k, c + 1); }
    }
    if (out.length >= n) break;
  }
  return out;
}

const PERIODS = ['7day', '1month', '3month', '6month', '12month', 'overall'];
const SETTINGS = {
  source: v => typeof v === 'string' && v.length < 40 ? v : undefined,
  period: v => PERIODS.includes(v) ? v : undefined,
  crate: v => [25, 50, 100, 250, 500].includes(+v) ? +v : undefined,
  rounds: v => [5, 10, 15, 20].includes(+v) ? +v : undefined,
  seconds: v => [20, 30, 45].includes(+v) ? +v : undefined,
  mode: v => ['pixel', 'blur'].includes(v) ? v : undefined,
  genres: v => Array.isArray(v) ? [...new Set(v.map(cleanTag).filter(t => TAG_OK.test(t)))].slice(0, 6) : undefined
};

export class Room {
  constructor(id, { apiKey, fetcher = fetchTopAlbums, tagFetcher = fetchTagAlbums, clueFetcher = fetchClues, coverFetcher = fetchCover, onEmpty = () => {} }) {
    this.id = id;
    this.apiKey = apiKey;
    this.fetcher = fetcher;
    this.tagFetcher = tagFetcher;
    this.clueFetcher = clueFetcher;
    this.coverFetcher = coverFetcher;
    this.onEmpty = onEmpty;
    this.players = new Map();
    this.hostId = null;
    this.phase = 'lobby';           // lobby | loading | round | reveal | over
    this.settings = { source: 'mix', period: 'overall', crate: 100, rounds: 10, seconds: 30, mode: 'pixel', genres: [] };
    this.deck = []; this.pool = []; this.idx = -1;
    this.round = null; this.reveal = null;
    this.timer = null; this.gen = 0; this.emptyTimer = null;
    this.pausedAt = null;
  }

  /* ---------- messaging ---------- */
  send(p, msg) { if (p?.ws?.readyState === 1) p.ws.send(JSON.stringify(msg)); }
  broadcast(msg) { const s = JSON.stringify(msg); for (const p of this.players.values()) if (p.ws?.readyState === 1) p.ws.send(s); }
  feed(text, kind = 'info') { this.broadcast({ t: 'feed', text, kind }); }

  snapshot() {
    const r = this.round, a = this.deck[this.idx];
    return {
      t: 'state', now: Date.now(), hostId: this.hostId, phase: this.phase, settings: this.settings,
      paused: !!this.pausedAt, pausedAt: this.pausedAt,
      players: [...this.players.values()].map(p => ({
        id: p.id, name: p.name, avatar: p.avatar, lastfm: p.lastfm, score: p.score, connected: p.connected,
        solved: r?.solved.get(p.id)?.pts ?? null, sharp: r?.sharp.get(p.id) || 0
      })),
      round: r && a ? { idx: this.idx, total: this.deck.length, img: coverPath(a.img),
        tiles: r.tiles, clues: { ...a.clues, owners: a.owners, plays: a.plays }, startsAt: r.startsAt, endsAt: r.endsAt, seconds: this.settings.seconds, mode: this.settings.mode } : null,
      reveal: this.phase === 'reveal' || this.phase === 'over' ? this.reveal : null
    };
  }
  sync() { this.broadcast(this.snapshot()); }
  coverMsg() { const a = this.deck[this.idx]; return a?.cover ? { t: 'cover', idx: this.idx, mime: a.cover.mime, b64: a.cover.b64 } : null; }

  /* ---------- presence ---------- */
  join(user, ws) {
    clearTimeout(this.emptyTimer);
    let p = this.players.get(user.id);
    if (p) {
      if (p.ws && p.ws !== ws) try { p.ws.close(4000, 'replaced'); } catch {}
      Object.assign(p, { ws, connected: true, name: user.name, avatar: user.avatar });
    } else {
      p = { ...user, ws, connected: true, lastfm: savedLastfm.get(user.id) || '', score: 0, lastGuess: 0 };
      this.players.set(user.id, p);
      if (this.phase !== 'lobby') this.feed(`${p.name} joined the race`);
    }
    if (!this.hostId || !this.players.get(this.hostId)?.connected) this.hostId = p.id;
    this.send(p, { t: 'you', id: p.id });
    if (this.pool.length && this.phase !== 'lobby') this.send(p, { t: 'pool', pool: this.pool });
    if ((this.phase === 'round' || this.phase === 'reveal') && this.coverMsg()) this.send(p, this.coverMsg());
    this.sync();
  }

  leave(id, ws) {
    const p = this.players.get(id);
    if (!p || p.ws !== ws) return;
    p.connected = false; p.ws = null;
    if (this.phase === 'lobby') this.players.delete(id);
    if (this.hostId === id) this.hostId = [...this.players.values()].find(x => x.connected)?.id || null;
    if (![...this.players.values()].some(x => x.connected)) {
      this.emptyTimer = setTimeout(() => { this.stop(); this.onEmpty(this.id); }, 5 * 60 * 1000);
    }
    this.checkAllSolved();
    this.sync();
  }

  stop() { clearTimeout(this.timer); this.gen++; this.pausedAt = null; }

  /* ---------- pause menu ---------- */
  pause(p) {
    if (this.pausedAt || (this.phase !== 'round' && this.phase !== 'reveal')) return;
    this.pausedAt = Date.now();
    clearTimeout(this.timer);
    this.feed(`⏸ ${p.name} paused the race`);
    this.sync();
  }
  resume(p) {
    if (!this.pausedAt) return;
    const d = Date.now() - this.pausedAt, gen = this.gen;
    this.pausedAt = null;
    if (this.phase === 'round' && this.round) {
      this.round.startsAt += d; this.round.endsAt += d;
      this.timer = setTimeout(() => this.endRound(gen), Math.max(0, this.round.endsAt - Date.now()));
    } else if (this.phase === 'reveal' && this.reveal) {
      this.reveal.nextAt += d;
      this.timer = setTimeout(() => this.next(gen), Math.max(0, this.reveal.nextAt - Date.now()));
    }
    this.feed(`▶ ${p.name} resumed the race`);
    this.sync();
  }
  toLobby(msg) {
    this.stop();
    this.phase = 'lobby'; this.round = null; this.reveal = null; this.deck = []; this.idx = -1;
    for (const [pid, x] of this.players) { x.score = 0; if (!x.connected) this.players.delete(pid); }
    this.sync();
    if (msg) this.feed(msg);
  }

  /* ---------- client messages ---------- */
  handle(id, m) {
    const p = this.players.get(id);
    if (!p || !m || typeof m.t !== 'string') return;
    const isHost = id === this.hostId;

    if (m.t === 'lastfm') {
      const u = String(m.username || '').trim();
      if (u && !/^[A-Za-z0-9_-]{2,15}$/.test(u)) return this.send(p, { t: 'error', msg: 'That doesn\'t look like a Last.fm username.' });
      p.lastfm = u; if (u) savedLastfm.set(id, u); else savedLastfm.delete(id); this.sync();
    }
    else if (m.t === 'settings' && isHost && (this.phase === 'lobby' || this.phase === 'over')) {
      for (const [k, check] of Object.entries(SETTINGS)) { const v = check(m.settings?.[k]); if (v !== undefined) this.settings[k] = v; }
      this.sync();
    }
    else if (m.t === 'start' && isHost && (this.phase === 'lobby' || this.phase === 'over')) this.start();
    else if (m.t === 'lobby' && isHost && this.phase === 'over') {
      this.phase = 'lobby'; this.round = null; this.reveal = null;
      for (const [pid, x] of this.players) { x.score = 0; if (!x.connected) this.players.delete(pid); }
      this.sync();
    }
    else if (m.t === 'pause' && isHost) this.pause(p);
    else if (m.t === 'resume' && isHost) this.resume(p);
    else if (m.t === 'endgame' && isHost && ['loading', 'round', 'reveal', 'over'].includes(this.phase)) this.toLobby(`${p.name} ended the race`);
    else if (m.t === 'guess') this.guess(p, String(m.text || '').slice(0, 200));
    else if (m.t === 'sharpen' && this.phase === 'round' && !this.pausedAt && !this.round.solved.has(id)) {
      const n = this.round.sharp.get(id) || 0;
      if (n < MAX_SHARP) { this.round.sharp.set(id, n + 1); this.sync(); }
    }
  }

  /* ---------- game flow ---------- */
  async start() {
    try { await this.startInner(); }
    catch (e) { console.error('start failed', e); this.phase = 'lobby'; this.sync(); this.feed('Something went wrong loading the crates. Try again.', 'warn'); }
  }

  async startInner() {
    const linked = [...this.players.values()].filter(p => p.connected && p.lastfm);
    const s = this.settings;
    const sources = s.source === 'mix' ? linked : s.source === 'genres' ? [] : linked.filter(p => p.id === s.source);
    const tags = s.source === 'mix' || s.source === 'genres' ? s.genres : [];
    if (!sources.length && !tags.length) return this.feed('Add a Last.fm username or pick a genre crate first.', 'warn');

    const gen = ++this.gen;
    this.phase = 'loading'; this.sync();
    const jobs = [
      ...sources.map(p => ({ label: p.name, what: p.lastfm, run: () => this.fetcher(this.apiKey, p.lastfm, s.period, s.crate) })),
      ...tags.map(t => ({ label: '#' + t, what: 'the ' + t + ' crate', run: () => this.tagFetcher(this.apiKey, t, s.crate) }))
    ];
    const results = await Promise.allSettled(jobs.map(j => j.run()));
    if (gen !== this.gen) return;

    const merged = new Map();
    results.forEach((r, i) => {
      const job = jobs[i];
      if (r.status === 'rejected') return this.feed(`Couldn't load ${job.what}: ${r.reason?.message || 'error'}`, 'warn');
      if (!r.value.length && job.label.startsWith('#')) return this.feed(`No albums found for ${job.what}. Try a different genre.`, 'warn');
      for (const a of r.value) {
        const key = norm(a.name) + '|' + norm(a.artist);
        const m = merged.get(key);
        if (m) { m.plays += a.plays; if (!m.owners.includes(job.label)) m.owners.push(job.label); }
        else merged.set(key, { ...a, owners: [job.label] });
      }
    });
    const all = [...merged.values()];
    if (all.length < 3) { this.phase = 'lobby'; this.sync(); return this.feed('Not enough albums with cover art. Try a longer era or another genre.', 'warn'); }

    const users = [...sources.map(p => p.lastfm.toLowerCase()), ...tags.map(t => 'tag:' + t)];
    const candidates = pickAlbums(all, s.rounds + 6, users, jobs.map(j => j.label));
    const covers = await mapLimit(candidates, 4, a => this.coverFetcher(a.img));
    if (gen !== this.gen) return;
    candidates.forEach((a, i) => a.cover = covers[i]);
    this.deck = candidates.filter(a => a.cover).slice(0, s.rounds);
    if (!this.deck.length) { this.phase = 'lobby'; this.sync(); return this.feed('Couldn\'t download any album covers. Try again in a moment.', 'warn'); }
    const clues = await mapLimit(this.deck, 4, a => this.clueFetcher(this.apiKey, a));
    if (gen !== this.gen) return;
    this.deck.forEach((a, i) => a.clues = clues[i] || {});
    markPlayed(users, this.deck);
    this.pool = all.map(a => [clean(a.name), a.artist]);
    for (const p of this.players.values()) p.score = 0;
    this.broadcast({ t: 'pool', pool: this.pool });
    this.idx = -1;
    this.next(gen);
  }

  next(gen) {
    if (gen !== this.gen) return;
    this.idx++;
    if (this.idx >= this.deck.length) { this.phase = 'over'; this.round = null; return this.sync(); }
    const startsAt = Date.now() + COUNTDOWN_MS;
    this.round = { startsAt, endsAt: startsAt + this.settings.seconds * 1000, solved: new Map(), sharp: new Map(),
      tiles: jumble(this.deck[this.idx].name) };
    this.reveal = null;
    this.phase = 'round';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.endRound(gen), this.round.endsAt - Date.now());
    this.sync();
    const cm = this.coverMsg();
    if (cm) this.broadcast(cm);
  }

  guess(p, text) {
    const r = this.round, a = this.deck[this.idx], now = Date.now();
    if (this.phase !== 'round' || this.pausedAt || !r || now < r.startsAt || r.solved.has(p.id)) return;
    if (now - p.lastGuess < 600) return;
    p.lastGuess = now;
    const g = norm(text);
    if (!g) return;
    if (g === norm(a.name)) {
      const order = r.solved.size;
      const left = Math.max(0, (r.endsAt - now) / (r.endsAt - r.startsAt));
      const sharp = r.sharp.get(p.id) || 0;
      const pts = Math.max(50, Math.round(100 + 900 * left) - sharp * SHARP_COST) + (ORDER_BONUS[order] || 0);
      r.solved.set(p.id, { pts, t: (now - r.startsAt) / 1000, order });
      p.score += pts;
      this.send(p, { t: 'result', ok: true, pts, name: clean(a.name) });
      this.feed(`${['🥇', '🥈', '🥉'][order] || '✅'} ${p.name} got it! +${pts}`, 'good');
      this.sync();
      this.checkAllSolved();
    } else {
      const m = this.pool.find(([n]) => norm(n) === g);
      const close = !!m && norm(m[1]) === norm(a.artist);
      this.send(p, { t: 'result', ok: false, close, text });
      this.feed(`${p.name} ✕${close ? ' (right artist!)' : ''}`, close ? 'close' : 'miss');
    }
  }

  checkAllSolved() {
    if (this.phase !== 'round' || !this.round || this.pausedAt) return;
    const active = [...this.players.values()].filter(p => p.connected);
    if (active.length && active.every(p => this.round.solved.has(p.id))) this.endRound(this.gen);
  }

  endRound(gen) {
    if (gen !== this.gen || this.phase !== 'round') return;
    clearTimeout(this.timer);
    const a = this.deck[this.idx], r = this.round;
    this.reveal = {
      name: clean(a.name), artist: a.artist, plays: a.plays, owners: a.owners,
      img: coverPath(a.img),
      solvers: [...r.solved.entries()].sort((x, y) => x[1].order - y[1].order)
        .map(([id, s]) => ({ name: this.players.get(id)?.name || '?', pts: s.pts, t: +s.t.toFixed(1) })),
      last: this.idx + 1 >= this.deck.length,
      nextAt: Date.now() + REVEAL_MS
    };
    this.phase = 'reveal';
    this.sync();
    this.timer = setTimeout(() => this.next(gen), REVEAL_MS);
  }
}
