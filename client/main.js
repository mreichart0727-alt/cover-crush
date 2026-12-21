import { DiscordSDK, RPCCloseCodes } from '@discord/embedded-app-sdk';
import './style.css';
import { GENRES, ALL_GENRES } from './genres.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// Inside Discord, requests to our own server go through the /.proxy path.
const IN_DISCORD = new URLSearchParams(location.search).has('frame_id');
const BASE = IN_DISCORD ? '/.proxy' : '';
const CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID;

const PIX = [5, 8, 13, 21, 34, 60];
const BLUR = [36, 24, 15, 9, 5, 2];
const SHARP = 1.7, MAX_SHARP = 3;

let S = null;            // latest server snapshot
let me = null;           // my player id
let offset = 0;          // server clock - local clock
let pool = [];
let ws = null, joinMsg = null, retry = 0;
let sdk = null, menuOpen = false, endArmed = 0;
let covers = {}, coverFail = {}, drawnKey = '', lastPhase = '', lastIdx = -1;

$('eq').innerHTML = Array.from({ length: 36 }, () =>
  `<i style="animation-duration:${(.4 + Math.random() * .9).toFixed(2)}s;animation-delay:-${Math.random().toFixed(2)}s"></i>`).join('');

/* ---------------- sign-in ---------------- */
async function boot() {
  if (IN_DISCORD) {
    try {
      sdk = new DiscordSDK(CLIENT_ID);
      await sdk.ready();
      const { code } = await sdk.commands.authorize({
        client_id: CLIENT_ID, response_type: 'code', state: '', prompt: 'none', scope: ['identify']
      });
      const r = await fetch(`${BASE}/api/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
      });
      const { access_token } = await r.json();
      if (!access_token) throw new Error('no token');
      await sdk.commands.authenticate({ access_token });
      joinMsg = { t: 'join', token: access_token, instanceId: sdk.instanceId };
      connect();
    } catch (e) {
      console.error(e);
      $('bootMsg').textContent = 'COULDN\'T SIGN IN. CLOSE AND RELAUNCH THE ACTIVITY.';
    }
  } else {
    // Browser test mode (server must run with ALLOW_DEV=1). ?room=name picks a room.
    $('bootMsg').classList.add('hide');
    $('devForm').classList.remove('hide');
    $('devName').value = store.get('cc_devName') || '';
    $('devForm').onsubmit = e => {
      e.preventDefault();
      const name = $('devName').value.trim();
      if (!name) return;
      store.set('cc_devName', name);
      let devId = sessionStorage.getItem('cc_devId');
      if (!devId) { devId = Math.random().toString(36).slice(2, 12); sessionStorage.setItem('cc_devId', devId); }
      joinMsg = { t: 'join', devName: name, devId, instanceId: 'dev-' + (new URLSearchParams(location.search).get('room') || 'lobby') };
      $('devForm').classList.add('hide'); $('bootMsg').classList.remove('hide');
      connect();
    };
  }
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${BASE}/api/ws`);
  ws.onopen = () => { retry = 0; ws.send(JSON.stringify(joinMsg)); };
  ws.onmessage = e => onMsg(JSON.parse(e.data));
  ws.onclose = ev => {
    if (ev.code === 4001) { $('bootMsg').textContent = 'SIGN-IN FAILED.'; return show('boot'); }
    if (ev.code === 4000) { $('bootMsg').textContent = 'OPENED IN ANOTHER WINDOW.'; return show('boot'); }
    $('bootMsg').textContent = 'RECONNECTING…';
    show('boot');
    setTimeout(connect, Math.min(8000, 800 * 2 ** retry++));
  };
}
const send = m => ws?.readyState === 1 && ws.send(JSON.stringify(m));

/* ---------------- messages ---------------- */
function onMsg(m) {
  if (m.t === 'you') me = m.id;
  else if (m.t === 'pool') pool = m.pool;
  else if (m.t === 'cover') loadCover(m);
  else if (m.t === 'state') { offset = m.now - Date.now(); S = m; render(); }
  else if (m.t === 'feed') { feed(m.text, m.kind); if (m.kind === 'warn') lobbyNote(m.text); }
  else if (m.t === 'error') { feed(m.msg, 'warn'); lobbyNote(m.msg); }
  else if (m.t === 'result') {
    if (m.ok) { $('sleeve').classList.add('glow'); confetti(); }
    else { shake(); $('guess').value = ''; }
  }
}

// Errors also show under the Start button, since the feed is only on the game screen.
let noteUntil = 0;
function lobbyNote(text) {
  noteUntil = Date.now() + 8000;
  $('startNote').textContent = '⚠ ' + text;
  $('startNote').style.color = '#ff8fa5';
  setTimeout(() => { if (Date.now() >= noteUntil) { $('startNote').style.color = ''; render(); } }, 8100);
}

function feed(text, kind = '') {
  const li = document.createElement('li');
  li.className = kind; li.textContent = text;
  $('feed').prepend(li);
  while ($('feed').children.length > 40) $('feed').lastChild.remove();
}

const show = id => { ['boot', 'lobby', 'game', 'over'].forEach(x => $(x).classList.toggle('hide', x !== id)); document.body.classList.toggle('playing', id === 'game'); };
const meP = () => S?.players.find(p => p.id === me);
const isHost = () => S?.hostId === me;
const now = () => Date.now() + offset;

function avatar(p, cls = 'av') {
  return p.avatar
    ? `<span class="${cls}"><img src="${esc(p.avatar)}" alt="" onerror="this.parentNode.textContent='${esc(p.name[0]?.toUpperCase() || '?')}'"></span>`
    : `<span class="${cls}">${esc(p.name[0]?.toUpperCase() || '?')}</span>`;
}

/* ---------------- render ---------------- */
function render() {
  if (!S || !me) return;
  const phase = S.phase;
  if (phase === 'lobby' || phase === 'loading') { show('lobby'); renderLobby(); }
  else if (phase === 'over') { show('over'); renderOver(); }
  else { show('game'); renderGame(); requestAnimationFrame(fitDeck); }
  if (phase !== 'round' && phase !== 'reveal') menuOpen = false;
  renderMenu();
  lastPhase = phase;
}

function renderLobby() {
  const host = isHost(), p = meP();
  $('lobbyPlayers').innerHTML = S.players.filter(x => x.connected).map(x => `
    <li>${avatar(x)}<span class="pname">${esc(x.name)}${x.id === me ? ' (you)' : ''}
      <small class="${x.lastfm ? '' : 'miss'}">${x.lastfm ? 'last.fm/' + esc(x.lastfm) : 'no Last.fm yet'}</small></span>
      ${x.id === S.hostId ? '<span class="crown" title="Host">👑</span>' : ''}</li>`).join('');

  if (document.activeElement !== $('lfm')) $('lfm').value = p?.lastfm || $('lfm').value;
  if (!p?.lastfm && store.get('cc_lfm') && !renderLobby.autoSent) { renderLobby.autoSent = true; send({ t: 'lastfm', username: store.get('cc_lfm') }); }

  const linked = S.players.filter(x => x.connected && x.lastfm);
  const genres = S.settings.genres || [];
  $('source').innerHTML = `<option value="mix">${genres.length && linked.length ? 'Everyone + genres' : genres.length ? 'Genre crates' : 'Everyone\'s mix'}</option>` +
    (genres.length && linked.length ? '<option value="genres">Genre crates only</option>' : '') +
    linked.map(x => `<option value="${esc(x.id)}">${esc(x.name)} only</option>`).join('');
  renderGenres(host, genres);
  for (const k of ['source', 'period', 'crate', 'rounds', 'seconds', 'mode']) {
    $(k).value = String(S.settings[k]);
    if (k === 'source' && $(k).value !== S.settings.source) $(k).value = 'mix';
    $(k).disabled = !host;
  }
  $('hostNote').textContent = host ? '· you\'re the host' : '· host picks';
  const loading = S.phase === 'loading';
  $('start').classList.toggle('hide', !host);
  const ready = linked.length || genres.length;
  $('start').disabled = loading || !ready;
  $('start').innerHTML = loading ? 'LOADING CRATES…' : '<span class="blink">▶ START RACE</span>';
  if (Date.now() < noteUntil && !loading) return;
  const crates = linked.length + genres.length;
  $('startNote').textContent = loading ? 'Digging through the crates…'
    : !ready ? (host ? 'Add a Last.fm username or pick a genre crate below.' : 'No Last.fm? Ask the host to add a genre crate.')
    : host ? `${crates} crate${crates > 1 ? 's' : ''} ready.` : 'Waiting for the host to start…';
}

function renderGame() {
  const r = S.round, p = meP();
  $('rnd').textContent = r ? `${r.idx + 1}/${r.total}` : '';
  const sc = $('myScore'), newScore = String(p?.score ?? 0);
  if (sc.textContent !== newScore) { sc.textContent = newScore; sc.classList.remove('pop'); void sc.offsetWidth; sc.classList.add('pop'); }

  // new record
  if (r && r.idx !== lastIdx) {
    lastIdx = r.idx; drawnKey = '';
    $('sleeve').classList.remove('glow');
    $('guess').value = '';
    let n = 0;
    $('tiles').innerHTML = r.tiles.map(w =>
      `<span class="w">${[...w].map(c => `<b class="${/[\p{L}\p{N}]/u.test(c) ? '' : 'p'}" style="animation-delay:${n++ * 35}ms">${esc(c)}</b>`).join('')}</span>`).join('');
    $('clues').innerHTML = clueCard(r.clues || {});
  }
  const solved = p?.solved != null;
  const revealing = S.phase === 'reveal';
  $('play').classList.toggle('hide', solved || revealing);
  $('tiles').classList.toggle('hide', revealing);
  $('clues').classList.toggle('hide', revealing);
  $('solvedTag').classList.toggle('hide', !solved || revealing);
  $('solvedTag').textContent = solved ? `GOT IT! +${p.solved} · WAITING FOR OTHERS` : '';
  const left = MAX_SHARP - (p?.sharp || 0);
  $('hint').disabled = left <= 0;
  $('hintCost').textContent = left > 0 ? `−100 · ${left} left` : 'used up';

  // leaderboard
  $('board').innerHTML = [...S.players].filter(x => x.connected || x.score).sort((a, b) => b.score - a.score).map(x => `
    <li class="${x.id === me ? 'me' : ''} ${x.solved != null ? 'done' : ''} ${x.connected ? '' : 'off'}">${avatar(x)}
      <span class="pname">${esc(x.name)}<small>${x.solved != null ? '✓ +' + x.solved : x.sharp ? '🔍'.repeat(x.sharp) : '&nbsp;'}</small></span>
      <span class="pts">${x.score}</span></li>`).join('');

  // reveal panel
  if (revealing && S.reveal) {
    const v = S.reveal;
    $('reveal').innerHTML = `
      <h2>${esc(v.name)}</h2><p>${esc(v.artist)}</p>
      <p class="from">${crateText(v.owners, v.plays)}</p>
      <ul class="sol">${v.solvers.length ? v.solvers.map((s, i) => `<li>${['🥇', '🥈', '🥉'][i] || '✅'} ${esc(s.name)} · ${s.t}s</li>`).join('') : '<li>Nobody got it 💀</li>'}</ul>
      <p class="nx" id="nx"></p>`;
    $('reveal').classList.remove('hide');
    if (lastPhase !== 'reveal' && !solved) shake();
  } else $('reveal').classList.add('hide');
}

const fmtNum = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);
function clueCard(c) {
  const rows = [];
  if (c.tags?.length) rows.push(['GENRE', `<span class="chips">${c.tags.map(t => `<i class="g">${esc(t)}</i>`).join('')}</span>`]);
  if (c.similar?.length) rows.push(['SOUNDS LIKE', `<span class="chips">${c.similar.map(t => `<i>${esc(t)}</i>`).join('')}</span>`]);
  const facts = [c.tracks && `${c.tracks} tracks`, c.listeners && `${fmtNum(c.listeners)} listeners on Last.fm`].filter(Boolean);
  if (facts.length) rows.push(['ALBUM', esc(facts.join(' · '))]);
  if (c.owners?.length) rows.push(['CRATE', crateText(c.owners, c.plays, true)]);
  return rows.map(([k, v]) => `<div class="clue"><b>${k}</b><span>${v}</span></div>`).join('');
}

// "From Marcus's crate · 120 scrobbles" / "From the #shoegaze crate"
function crateText(owners = [], plays = 0, short = false) {
  const people = owners.filter(o => !o.startsWith('#')), tags = owners.filter(o => o.startsWith('#'));
  const who = [people.length && `${listJoin(people)}'s`, tags.length && `the ${listJoin(tags)}`].filter(Boolean).join(' & ');
  const n = people.length && plays ? ` · ${plays.toLocaleString()} ${short ? 'plays' : 'scrobbles'}` : '';
  return short ? esc(who.replace(/'s$/, '') + n) : `From ${esc(who)} crate${tags.length + people.length > 1 ? 's' : ''}${esc(n)}`;
}

const listJoin =a => a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' & ' + a.at(-1);

function renderOver() {
  const ranked = [...S.players].filter(x => x.connected || x.score).sort((a, b) => b.score - a.score);
  const top = [ranked[1], ranked[0], ranked[2]];
  const H = [110, 150, 80], C = ['#b7a6d6', '#ffd23f', '#ff9f5a'], N = [2, 1, 3];
  $('podium').innerHTML = top.map((p, i) => p ? `<div>${avatar(p)}<div class="n">${esc(p.name)}</div><div class="s">${p.score}</div>
    <div class="step" style="height:${H[i]}px;background:${C[i]}">${N[i]}</div></div>` : '<div></div>').join('');
  $('finalBoard').innerHTML = ranked.map(x => `<li class="${x.id === me ? 'me' : ''}">${avatar(x)}<span class="pname">${esc(x.name)}</span><span class="pts">${x.score}</span></li>`).join('');
  $('again').classList.toggle('hide', !isHost());
  $('againNote').textContent = isHost() ? '' : 'Waiting for the host…';
  if (lastPhase !== 'over' && ranked[0]?.id === me) confetti(260);
}

/* ---------------- covers (sent over the WebSocket) ---------------- */
function loadCover(m) {
  try {
    const bin = atob(m.b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    createImageBitmap(new Blob([u8], { type: m.mime }))
      .then(bmp => { for (const k in covers) if (+k < m.idx - 1) { covers[k].close?.(); delete covers[k]; } covers[m.idx] = bmp; drawnKey = ''; })
      .catch(e => { console.warn('[CoverCrush] cover decode failed', e); coverFail[m.idx] = true; drawnKey = ''; });
  } catch (e) { console.warn('[CoverCrush] bad cover message', e); coverFail[m.idx] = true; drawnKey = ''; }
}

/* ---------------- canvas loop ---------------- */
function frame() {
  requestAnimationFrame(frame);
  if (!S || !S.round || (S.phase !== 'round' && S.phase !== 'reveal')) return;
  const r = S.round, t = S.paused ? S.pausedAt : now(), p = meP();
  const total = r.seconds * 1000;
  const remain = Math.max(0, r.endsAt - t);

  const counting = S.phase === 'round' && t < r.startsAt;
  $('count').classList.toggle('hide', !counting);
  if (counting) $('count').textContent = Math.ceil((r.startsAt - t) / 1000);

  if (S.phase === 'round') {
    $('timebar').style.transform = `scaleX(${counting ? 1 : remain / total})`;
    const secs = counting ? r.seconds : Math.ceil(remain / 1000);
    $('clock').textContent = secs;
    $('clock').classList.toggle('urgent', !counting && secs <= 5);
  } else {
    $('timebar').style.transform = 'scaleX(0)';
    const nx = $('nx');
    if (nx && S.reveal) nx.textContent = S.reveal.last ? 'FINAL RESULTS IN ' + Math.max(0, Math.ceil((S.reveal.nextAt - t) / 1000)) : 'NEXT RECORD IN ' + Math.max(0, Math.ceil((S.reveal.nextAt - t) / 1000));
  }

  const full = S.phase === 'reveal' || p?.solved != null;
  const stage = Math.min(5, Math.max(0, Math.floor((t - r.startsAt) / (total / 6))));
  const key = [r.idx, full, counting, stage, p?.sharp || 0, !!covers[r.idx], !!coverFail[r.idx]].join(':');
  if (key === drawnKey) return;
  drawnKey = key;
  draw(full, counting, stage, p?.sharp || 0, r.mode, covers[r.idx], coverFail[r.idx]);
}

function draw(full, counting, stage, sharp, mode, img, failed) {
  const cv = $('cv'), c = cv.getContext('2d'), W = cv.width;
  c.filter = 'none'; c.imageSmoothingEnabled = true;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, W);
  if (counting || !img) { $('res').textContent = counting ? 'GET READY' : failed ? 'COVER FAILED' : 'LOADING'; return; }
  if (full) { c.drawImage(img, 0, 0, W, W); $('res').textContent = 'FULL RES'; return; }
  const f = SHARP ** sharp;
  if (mode === 'blur') {
    const b = BLUR[stage] / f;
    c.filter = `blur(${b * W / 300}px)`; c.drawImage(img, -50, -50, W + 100, W + 100);
    $('res').textContent = `BLUR ${Math.round(b)}`;
  } else {
    const n = Math.min(160, Math.round(PIX[stage] * f));
    const off = document.createElement('canvas'); off.width = off.height = n;
    off.getContext('2d').drawImage(img, 0, 0, n, n);
    c.imageSmoothingEnabled = false; c.drawImage(off, 0, 0, W, W);
    $('res').textContent = `${n}×${n}`;
  }
}
requestAnimationFrame(frame);

// Shrink the cover until the whole game fits the window (no scrolling while playing).
function fitDeck() {
  if (!document.body.classList.contains('playing')) return;
  const deck = document.querySelector('.g-cover .deck'), cover = document.querySelector('.g-cover'), game = $('game');
  deck.style.width = '';
  for (let i = 0; i < 8; i++) {
    const over = innerWidth > 600 ? cover.scrollHeight - cover.clientHeight : game.scrollHeight - game.clientHeight;
    if (over <= 1) break;
    const w = deck.getBoundingClientRect().width;
    const nw = Math.max(110, w - over * 1.18 - 2);
    if (nw >= w) break;
    deck.style.width = nw + 'px';
  }
}
addEventListener('resize', () => requestAnimationFrame(fitDeck));
const fitObserver = new ResizeObserver(() => requestAnimationFrame(fitDeck));
for (const el of [document.querySelector('.g-cover'), document.querySelector('.hud'), $('game'), $('tiles')]) fitObserver.observe(el);
document.fonts?.ready.then(() => requestAnimationFrame(fitDeck));
setInterval(() => { if (document.body.classList.contains('playing')) fitDeck(); }, 1000);

function shake() { const s = $('sleeve'); s.classList.remove('shake'); void s.offsetWidth; s.classList.add('shake'); }

/* ---------------- inputs ---------------- */
$('lfmForm').onsubmit = e => {
  e.preventDefault();
  const u = $('lfm').value.trim();
  store.set('cc_lfm', u);
  send({ t: 'lastfm', username: u });
};
for (const k of ['source', 'period', 'crate', 'rounds', 'seconds', 'mode'])
  $(k).onchange = () => send({ t: 'settings', settings: { [k]: $(k).value } });
$('start').onclick = () => send({ t: 'start' });
$('again').onclick = () => send({ t: 'lobby' });
$('go').onclick = () => { send({ t: 'guess', text: $('guess').value }); hideSugg(); };
$('hint').onclick = () => { send({ t: 'sharpen' }); $('guess').focus(); };

// autocomplete over the room's combined crate
let sel = -1, opts = [];
const normL = s => s.toLowerCase();
function hideSugg() { $('sl').classList.add('hide'); sel = -1; }
function showSugg() {
  const q = normL($('guess').value.trim());
  if (q.length < 2) return hideSugg();
  const seen = new Set();
  opts = pool.filter(([n, a]) => normL(n + ' ' + a).includes(q) && !seen.has(normL(n)) && seen.add(normL(n))).slice(0, 8);
  if (!opts.length) return hideSugg();
  sel = -1;
  $('sl').innerHTML = opts.map(([n, a], i) => `<li data-i="${i}">${esc(n)} <span>· ${esc(a)}</span></li>`).join('');
  $('sl').classList.remove('hide');
}
const mark = () => [...$('sl').children].forEach((li, i) => li.classList.toggle('on', i === sel));
$('guess').addEventListener('input', showSugg);
$('guess').addEventListener('keydown', e => {
  const open = !$('sl').classList.contains('hide');
  if (e.key === 'ArrowDown' && open) { sel = Math.min(sel + 1, opts.length - 1); mark(); e.preventDefault(); }
  else if (e.key === 'ArrowUp' && open) { sel = Math.max(sel - 1, 0); mark(); e.preventDefault(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    if (open && sel >= 0) { $('guess').value = opts[sel][0]; hideSugg(); }
    else { send({ t: 'guess', text: $('guess').value }); hideSugg(); }
  }
  else if (e.key === 'Escape') hideSugg();
});
$('sl').addEventListener('mousedown', e => {
  const li = e.target.closest('li');
  if (li) { e.preventDefault(); $('guess').value = opts[+li.dataset.i][0]; hideSugg(); $('guess').focus(); }
});
$('guess').addEventListener('blur', () => setTimeout(hideSugg, 120));

/* ---------------- pixel confetti ---------------- */
const fx = $('fx'), fc = fx.getContext('2d');
let parts = [], raf = 0;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
function confetti(n = 120) {
  if (calm) return;
  fx.width = innerWidth; fx.height = innerHeight;
  const r = $('sleeve').getBoundingClientRect();
  const cx = r.width ? r.left + r.width / 2 : innerWidth / 2, cy = r.height ? r.top + r.height / 2 : innerHeight / 3;
  const cols = ['#ff2d55', '#ffd23f', '#2ee6d6', '#4dff9a', '#fbf4ff'];
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 9;
    parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 5, s: 4 + (Math.random() * 6 | 0), c: cols[i % cols.length], life: 70 + Math.random() * 40 });
  }
  if (!raf) raf = requestAnimationFrame(tick);
}
function tick() {
  fc.clearRect(0, 0, fx.width, fx.height);
  parts = parts.filter(p => p.life-- > 0);
  for (const p of parts) {
    p.vy += .32; p.vx *= .985; p.x += p.vx; p.y += p.vy;
    fc.globalAlpha = Math.min(1, p.life / 30); fc.fillStyle = p.c;
    fc.fillRect(Math.round(p.x / 3) * 3, Math.round(p.y / 3) * 3, p.s, p.s);
  }
  raf = parts.length ? requestAnimationFrame(tick) : (fc.clearRect(0, 0, fx.width, fx.height), 0);
}

boot();

/* ---------------- genre crates ---------------- */
$('genreList').innerHTML = ALL_GENRES.map(g => `<option value="${esc(g)}">`).join('');
$('genreGroups').innerHTML = Object.entries(GENRES).map(([fam, list]) =>
  `<div class="gfam"><b>${esc(fam.toUpperCase())}</b><div>${list.map(g => `<button type="button" class="gpick" data-g="${esc(g)}">${esc(g)}</button>`).join('')}</div></div>`).join('');
const genreTag = s => s.toLowerCase().replace(/^#/, '').replace(/\s+/g, ' ').trim();
function setGenres(list) { send({ t: 'settings', settings: { genres: list } }); }
function addGenre(g) {
  g = genreTag(g);
  const cur = S?.settings.genres || [];
  if (!g || cur.includes(g)) return;
  if (cur.length >= 6) return lobbyNote('Up to 6 genre crates at once.');
  setGenres([...cur, g]);
  if (S?.settings.source !== 'mix' && S?.settings.source !== 'genres') send({ t: 'settings', settings: { source: 'mix' } });
}
function renderGenres(host, genres) {
  $('genreChips').innerHTML = genres.length
    ? genres.map(g => `<span class="gchip">#${esc(g)}${host ? `<button type="button" data-x="${esc(g)}" aria-label="Remove ${esc(g)}">✕</button>` : ''}</span>`).join('')
    : `<span class="note">${host ? 'None yet. Anyone can play from a genre crate.' : 'The host can add genre crates.'}</span>`;
  $('genreForm').classList.toggle('hide', !host);
  $('genreBrowse').classList.toggle('hide', !host);
  for (const b of document.querySelectorAll('.gpick')) b.classList.toggle('on', genres.includes(b.dataset.g));
}
$('genreForm').onsubmit = e => { e.preventDefault(); addGenre($('genreIn').value); $('genreIn').value = ''; };
$('genreDice').onclick = () => {
  const cur = S?.settings.genres || [], left = ALL_GENRES.filter(g => !cur.includes(g));
  addGenre(left[Math.random() * left.length | 0]);
};
$('genreChips').onclick = e => { const x = e.target.closest('[data-x]')?.dataset.x; if (x) setGenres((S?.settings.genres || []).filter(g => g !== x)); };
$('genreGroups').onclick = e => {
  const g = e.target.closest('.gpick')?.dataset.g; if (!g) return;
  const cur = S?.settings.genres || [];
  cur.includes(g) ? setGenres(cur.filter(x => x !== g)) : addGenre(g);
};

/* ---------------- pause menu ---------------- */
function renderMenu() {
  const inRace = S && (S.phase === 'round' || S.phase === 'reveal');
  const open = inRace && (menuOpen || S.paused);
  $('menu').classList.toggle('hide', !open);
  document.body.classList.toggle('paused', !!(inRace && S.paused));
  if (!open) return;
  const host = isHost(), hostName = S.players.find(x => x.id === S.hostId)?.name || 'The host';
  $('menuTitle').textContent = S.paused ? 'PAUSED' : 'MENU';
  $('menuNote').textContent = S.paused
    ? (host ? 'The race is frozen for everyone.' : `${hostName} paused the race.`)
    : (host ? 'Back to lobby ends the race for everyone.' : `Only ${hostName} (host) can pause or end the race.`);
  const b = [];
  if (host) {
    b.push(S.paused ? '<button class="btn" data-act="resume">▶ RESUME</button>'
                    : '<button class="btn" data-act="pause">PAUSE FOR EVERYONE</button>');
    b.push(`<button class="btn c" data-act="endgame">${Date.now() < endArmed ? 'TAP AGAIN TO END' : 'BACK TO LOBBY'}</button>`);
  }
  if (!S.paused) b.push('<button class="btn ghost" data-act="close">BACK TO GAME</button>');
  b.push('<button class="btn ghost danger" data-act="leave">LEAVE GAME</button>');
  $('menuBtns').innerHTML = b.join('');
}

function leaveGame() {
  try { ws?.close(1000); } catch {}
  ws = null; joinMsg = null;
  if (sdk) { try { sdk.close(RPCCloseCodes.CLOSE_NORMAL, 'Left the game'); return; } catch {} }
  $('bootMsg').textContent = 'YOU LEFT THE GAME. RELAUNCH TO PLAY AGAIN.';
  menuOpen = false; renderMenu(); show('boot');
}

$('menuBtn').onclick = () => { menuOpen = true; renderMenu(); };
$('menuBtns').onclick = e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'close') { menuOpen = false; renderMenu(); }
  else if (act === 'pause') { send({ t: 'pause' }); }
  else if (act === 'resume') { menuOpen = false; send({ t: 'resume' }); }
  else if (act === 'endgame') {
    if (Date.now() < endArmed) { endArmed = 0; menuOpen = false; send({ t: 'endgame' }); }
    else { endArmed = Date.now() + 3000; renderMenu(); setTimeout(renderMenu, 3100); }
  }
  else if (act === 'leave') leaveGame();
};
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !S || (S.phase !== 'round' && S.phase !== 'reveal')) return;
  if ($('sl') && !$('sl').classList.contains('hide')) return;
  if (S.paused) { if (isHost()) send({ t: 'resume' }); return; }
  menuOpen = !menuOpen; renderMenu();
});
