import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room, isLastfmImageHost } from './game.js';

try { process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env')); } catch {}

const {
  VITE_DISCORD_CLIENT_ID: CLIENT_ID,
  DISCORD_CLIENT_SECRET: CLIENT_SECRET,
  LASTFM_API_KEY,
  PORT = 3001,
  ALLOW_DEV = '0'
} = process.env;

if (!LASTFM_API_KEY) console.warn('⚠ LASTFM_API_KEY is not set. Games will fail to load albums.');
if (!CLIENT_ID || !CLIENT_SECRET) console.warn('⚠ Discord client ID/secret not set. Only dev (browser) joins will work.');

const app = express();
app.use(express.json({ limit: '10kb' }));

// Discord OAuth: swap the one-time code for an access token. The secret never leaves the server.
app.post('/api/token', async (req, res) => {
  const code = req.body?.code;
  if (typeof code !== 'string' || !code) return res.status(400).json({ error: 'missing code' });
  try {
    const r = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code })
    });
    const j = await r.json();
    if (!r.ok) return res.status(400).json({ error: j.error || 'token exchange failed' });
    res.json({ access_token: j.access_token });
  } catch {
    res.status(502).json({ error: 'discord unreachable' });
  }
});

// Album art proxy: covers come from our own origin, so Discord's sandbox allows them
// and the canvas can pixelate them. Only Last.fm image hosts are allowed.
app.get('/api/img', async (req, res) => {
  let u;
  try { u = new URL(String(req.query.u)); } catch { return res.sendStatus(400); }
  if (u.protocol !== 'https:' || !isLastfmImageHost(u.hostname)) return res.sendStatus(400);
  try {
    const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/')) return res.sendStatus(502);
    res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.sendStatus(502);
  }
});

// Path-style cover route: /api/cover/<base64url of the Last.fm image path>.
// No query string and no URL inside the URL, which Discord's proxy handles reliably.
app.get('/api/cover/:p', async (req, res) => {
  let p;
  try { p = Buffer.from(String(req.params.p).replace(/\.\w+$/, ''), 'base64url').toString(); } catch { return res.sendStatus(400); }
  if (!/^\/i\/u\/[\w./-]+$/.test(p) || p.includes('..')) return res.sendStatus(400);
  try {
    const r = await fetch('https://lastfm.freetls.fastly.net' + p, { signal: AbortSignal.timeout(10000) });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/')) return res.sendStatus(502);
    res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.sendStatus(502);
  }
});

// The app icon, so it can be fetched for the Developer Portal upload.
app.get('/api/logo.png', (_req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.sendFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../cover-crush-icon.png'));
});

app.get('/api/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

// In production, serve the built client.
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.use((req, res, next) => req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(path.join(dist, 'index.html')) : next());
}

/* ---------- realtime ---------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const rooms = new Map();

function getRoom(id) {
  let r = rooms.get(id);
  if (!r) {
    r = new Room(id, { apiKey: LASTFM_API_KEY, onEmpty: rid => rooms.delete(rid) });
    rooms.set(id, r);
  }
  return r;
}

async function identify(m) {
  if (typeof m.token === 'string' && m.token) {
    try {
      const r = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${m.token}` } });
      if (!r.ok) return null;
      const u = await r.json();
      return {
        id: u.id,
        name: u.global_name || u.username,
        avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null
      };
    } catch { return null; }
  }
  if (ALLOW_DEV === '1' && typeof m.devName === 'string' && m.devName.trim()) {
    const id = 'dev-' + String(m.devId || Math.random().toString(36).slice(2)).replace(/[^\w-]/g, '').slice(0, 24);
    return { id, name: m.devName.trim().slice(0, 24), avatar: null };
  }
  return null;
}

server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/api/ws') return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

wss.on('connection', ws => {
  let room = null, uid = null, joining = false;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', async raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join') {
      if (room || joining) return;
      joining = true;
      const user = await identify(m);
      if (!user || typeof m.instanceId !== 'string' || !m.instanceId) {
        ws.send(JSON.stringify({ t: 'error', msg: 'Could not sign you in.' }));
        return ws.close(4001, 'auth');
      }
      room = getRoom(m.instanceId.slice(0, 100));
      uid = user.id;
      room.join(user, ws);
      return;
    }
    room?.handle(uid, m);
  });
  ws.on('close', () => room?.leave(uid, ws));
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false; ws.ping();
  }
}, 30000).unref();

server.listen(PORT, () => console.log(`🎛  Cover Crush server on http://localhost:${PORT}`));
