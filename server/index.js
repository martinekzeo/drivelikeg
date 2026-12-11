// DRIVE LIKE G – game server.
//   * serves the built client from ../dist (or $DIST_DIR)
//   * GET /api/rooms, GET /healthz
//   * WebSocket relay at /ws: rooms per map (max 16), binary player states relayed as-is (id stamped),
//     JSON control messages (see src/net/protocol.js). No physics on the server.
//
// Env: PORT (8787), HOST (0.0.0.0), DIST_DIR (../dist), MAX_CONNECTIONS (256), LOG_LEVEL ('info' | 'quiet')
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { WebSocketServer } from 'ws';
import {
  PROTOCOL_VERSION, MAX_PLAYERS, STATE_SIZE, ERR, MSG,
  validState, sanitizeName, sanitizeChat, sanitizeId, sanitizeTune,
} from '../src/net/protocol.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const DIST = path.resolve(process.env.DIST_DIR || path.join(HERE, '..', 'dist'));
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS) || 256;
const QUIET = process.env.LOG_LEVEL === 'quiet';

const HELLO_TIMEOUT = 5000;       // ms to send `hello` after connecting
const IDLE_TIMEOUT = 30000;       // ms without any message → drop (background tabs throttle timers)
const STATE_RATE = 30;            // states / s per client (token bucket)
const STATE_BURST = 10;
const CHAT_RATE = 1;              // chat / s, burst 3
const CHAT_BURST = 3;
const CAR_RATE = 0.5;             // car/tune changes / s, burst 4
const CAR_BURST = 4;
const CTRL_RATE = 20;             // other JSON messages / s, burst 20
const SLOW_CLIENT_BYTES = 256 * 1024; // skip relaying states to sockets with this much queued

// Server clock: monotonic, epoch-anchored, seconds since 2026-01-01 (keeps numbers moderate for traffic maths).
const EPOCH = Date.UTC(2026, 0, 1) / 1000;
const serverTime = () => (performance.timeOrigin + performance.now()) / 1000 - EPOCH;

function log(...a) {
  if (!QUIET) console.log(new Date().toISOString(), ...a);
}

// =============================================================================================
// static files
// =============================================================================================
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.ktx2': 'image/ktx2',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt', '.xml', '.wasm', '.gltf', '.webmanifest', '.bin']);
const gzCache = new Map(); // abs path → { mtimeMs, buf }
let gzCacheBytes = 0;
const GZ_CACHE_MAX = 64 * 1024 * 1024;

function resolveStatic(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0') || p.includes('\\')) return null;
  if (p.endsWith('/')) p += 'index.html';
  const abs = path.resolve(DIST, '.' + path.posix.normalize('/' + p));
  if (abs !== DIST && !abs.startsWith(DIST + path.sep)) return null;
  return abs;
}

async function statFile(abs) {
  try {
    const st = await fsp.stat(abs);
    return st.isFile() ? st : null;
  } catch { return null; }
}

async function serveStatic(req, res, urlPath) {
  let abs = resolveStatic(urlPath);
  if (!abs) return send(res, 400, 'Bad request');
  let st = await statFile(abs);
  // extension-less unknown route → SPA fallback to index.html
  if (!st && !path.extname(abs)) { abs = path.join(DIST, 'index.html'); st = await statFile(abs); }
  if (!st) {
    if (urlPath === '/' || urlPath === '/index.html') return send(res, 503, 'Klient není sestavený (spusť npm run build).');
    return send(res, 404, 'Not found');
  }
  const ext = path.extname(abs).toLowerCase();
  const rel = path.relative(DIST, abs).split(path.sep).join('/');
  const isIndex = ext === '.html';
  const hashed = rel.startsWith('assets/') || /[.-][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(rel);
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isIndex ? 'no-cache' : hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    'ETag': etag,
    'Last-Modified': st.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }

  const ae = String(req.headers['accept-encoding'] || '');
  // 1) precompressed sibling (.br / .gz)
  if (COMPRESSIBLE.has(ext) || ext === '.wasm') {
    for (const [enc, suffix] of [['br', '.br'], ['gzip', '.gz']]) {
      if (!new RegExp(`\\b${enc}\\b`).test(ae)) continue;
      const cst = await statFile(abs + suffix);
      if (cst && cst.mtimeMs >= st.mtimeMs) { // ignore stale siblings
        headers['Content-Encoding'] = enc;
        headers['Content-Length'] = cst.size;
        res.writeHead(200, headers);
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(abs + suffix).on('error', () => res.destroy()).pipe(res);
      }
    }
  }
  // 2) on-the-fly gzip (cached in memory) for text assets
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(ae) && st.size > 512 && st.size < 32 * 1024 * 1024) {
    let c = gzCache.get(abs);
    if (!c || c.mtimeMs !== st.mtimeMs) {
      const raw = await fsp.readFile(abs);
      const buf = await new Promise((ok, fail) => zlib.gzip(raw, { level: 6 }, (e, b) => (e ? fail(e) : ok(b))));
      if (c) gzCacheBytes -= c.buf.length;
      c = { mtimeMs: st.mtimeMs, buf };
      if (gzCacheBytes + buf.length > GZ_CACHE_MAX) { gzCache.clear(); gzCacheBytes = 0; }
      gzCache.set(abs, c); gzCacheBytes += buf.length;
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = c.buf.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : c.buf);
  }
  // 3) plain (with single Range support for audio/video seeking)
  headers['Accept-Ranges'] = 'bytes';
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    start = Math.max(0, start); end = Math.min(st.size - 1, end);
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(abs, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(abs).on('error', () => res.destroy()).pipe(res);
}

function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  const buf = Buffer.from(body);
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(buf);
}

function sendJson(res, obj) {
  send(res, 200, JSON.stringify(obj), 'application/json; charset=utf-8', {
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*', // the GitHub Pages build may list rooms of this server
  });
}

const httpServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/healthz') {
      const cpu = process.cpuUsage();
      return sendJson(res, {
        ok: true, uptime: Math.round(process.uptime()), players: clients.size, rooms: rooms.size, serverTime: serverTime(),
        cpuMs: Math.round((cpu.user + cpu.system) / 1000), rssMB: Math.round(process.memoryUsage.rss() / 1048576),
      });
    }
    if (p === '/api/rooms') {
      if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', { 'Access-Control-Allow-Origin': '*' });
      const list = [];
      for (const r of rooms.values()) list.push({ mapId: r.mapId, players: r.clients.size, max: MAX_PLAYERS });
      return sendJson(res, list);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain', { Allow: 'GET, HEAD' });
    await serveStatic(req, res, p);
  } catch (e) {
    console.error('http error', e);
    if (!res.headersSent) send(res, 500, 'Server error'); else res.destroy();
  }
});
httpServer.keepAliveTimeout = 65000; // longer than typical proxy idle timeouts

// =============================================================================================
// multiplayer
// =============================================================================================
/** @type {Map<string, { mapId: string, clients: Map<number, Client> }>} */
const rooms = new Map();
/** @type {Set<Client>} */
const clients = new Set();
const usedIds = new Set();
let nextId = 1;

function allocId() {
  for (let i = 0; i < 65535; i++) {
    const id = nextId;
    nextId = nextId >= 65535 ? 1 : nextId + 1;
    if (!usedIds.has(id)) { usedIds.add(id); return id; }
  }
  return 0;
}

class Bucket {
  constructor(rate, burst) { this.rate = rate; this.burst = burst; this.tokens = burst; this.last = performance.now(); }
  take() {
    const now = performance.now();
    this.tokens = Math.min(this.burst, this.tokens + (now - this.last) * 0.001 * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

class Client {
  constructor(ws, ip) {
    this.ws = ws;
    this.ip = ip;
    this.id = 0;
    this.name = '';
    this.carId = '';
    this.tune = {};
    this.room = null;
    this.ping = 0;
    this.lastSeen = performance.now();
    this.connectedAt = this.lastSeen;
    this.lastState = null; // Buffer(STATE_SIZE)
    this.states = new Bucket(STATE_RATE, STATE_BURST);
    this.chats = new Bucket(CHAT_RATE, CHAT_BURST);
    this.cars = new Bucket(CAR_RATE, CAR_BURST);
    this.ctrl = new Bucket(CTRL_RATE, CTRL_RATE);
    this.dropped = 0;
    this.relayed = 0;
  }
  info() { return { id: this.id, name: this.name, carId: this.carId, tune: this.tune, ping: this.ping }; }
  json(obj) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
}

function broadcastJson(room, obj, except) {
  const s = JSON.stringify(obj);
  for (const c of room.clients.values()) if (c !== except && c.ws.readyState === 1) c.ws.send(s);
}

function reject(c, code, message) {
  c.json({ t: MSG.ERROR, code, message });
  c.ws.close(4000, code);
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024, perMessageDeflate: false, clientTracking: false });

httpServer.on('upgrade', (req, socket, head) => {
  let p = '/';
  try { p = new URL(req.url, 'http://x').pathname; } catch { /* ignore */ }
  if (p !== '/ws') { socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws, req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const c = new Client(ws, ip);
  if (clients.size >= MAX_CONNECTIONS || shuttingDown) {
    reject(c, shuttingDown ? ERR.SHUTDOWN : ERR.SERVER_FULL, shuttingDown ? 'Server se restartuje, zkus to za chvíli.' : 'Server je plný, zkus to později.');
    return;
  }
  clients.add(c);
  ws.binaryType = 'nodebuffer';
  ws.on('message', (data, isBinary) => {
    c.lastSeen = performance.now();
    if (isBinary) onState(c, data); else onJson(c, data);
  });
  ws.on('close', () => onClose(c));
  ws.on('error', () => { /* close follows */ });
});

function onState(c, buf) {
  if (!c.room) return;
  if (buf.length !== STATE_SIZE) return;
  if (!c.states.take()) { c.dropped++; return; }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  if (!validState(dv, 0)) return;
  buf.writeUInt16LE(c.id, 1); // stamp sender id
  if (!c.lastState) c.lastState = Buffer.allocUnsafe(STATE_SIZE);
  buf.copy(c.lastState);
  for (const o of c.room.clients.values()) {
    if (o === c || o.ws.readyState !== 1 || o.ws.bufferedAmount > SLOW_CLIENT_BYTES) continue;
    o.ws.send(buf, { binary: true });
  }
  c.relayed++;
}

function onJson(c, data) {
  if (data.length > 4096) return;
  let m;
  try { m = JSON.parse(data.toString('utf8')); } catch { return; }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;

  if (m.t === MSG.PING) {
    // answer immediately (time sync wants minimal server-side delay)
    if (!c.ctrl.take()) return;
    const cT = Number(m.c);
    c.json({ t: MSG.PONG, c: Number.isFinite(cT) ? cT : 0, s: serverTime() });
    const rtt = Number(m.rtt);
    if (Number.isFinite(rtt) && rtt >= 0 && rtt < 60000) c.ping = Math.round(rtt);
    return;
  }
  if (m.t === MSG.HELLO) return onHello(c, m);
  if (!c.room) return;
  if (m.t === MSG.CHAT) {
    if (!c.chats.take()) {
      c.json({ t: MSG.CHAT, id: 0, name: '', text: 'Píšeš moc rychle, zpomal.', system: true });
      return;
    }
    const text = sanitizeChat(m.text);
    if (!text) return;
    broadcastJson(c.room, { t: MSG.CHAT, id: c.id, name: c.name, text });
    return;
  }
  if (m.t === MSG.CAR) {
    if (!c.cars.take()) return;
    const carId = sanitizeId(m.carId);
    if (!carId) return;
    c.carId = carId;
    c.tune = sanitizeTune(m.tune);
    broadcastJson(c.room, { t: MSG.CAR, id: c.id, carId: c.carId, tune: c.tune }, c);
  }
}

function uniqueName(room, name) {
  const taken = new Set();
  for (const o of room.clients.values()) taken.add(o.name.toLowerCase());
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 100; i++) {
    const suffix = ' ' + i;
    const n = Array.from(name).slice(0, 16 - suffix.length).join('') + suffix;
    if (!taken.has(n.toLowerCase())) return n;
  }
  return name;
}

function onHello(c, m) {
  if (c.room) return;
  if (m.version !== PROTOCOL_VERSION) {
    return reject(c, ERR.VERSION, 'Máš starou verzi hry – obnov stránku (Ctrl+F5).');
  }
  const mapId = sanitizeId(m.mapId);
  const carId = sanitizeId(m.carId);
  if (!mapId || !carId) return reject(c, ERR.BAD, 'Neplatná mapa nebo auto.');
  let room = rooms.get(mapId);
  if (room && room.clients.size >= MAX_PLAYERS) {
    return reject(c, ERR.FULL, `Místnost je plná (${MAX_PLAYERS}/${MAX_PLAYERS}). Zkus jinou mapu nebo počkej.`);
  }
  const id = allocId();
  if (!id) return reject(c, ERR.SERVER_FULL, 'Server je plný, zkus to později.');
  if (!room) { room = { mapId, clients: new Map() }; rooms.set(mapId, room); }
  c.id = id;
  c.name = uniqueName(room, sanitizeName(m.name) || `Řidič ${id}`);
  c.carId = carId;
  c.tune = sanitizeTune(m.tune);
  const players = [];
  for (const o of room.clients.values()) players.push(o.info());
  c.json({ t: MSG.WELCOME, id, name: c.name, players, serverTime: serverTime(), max: MAX_PLAYERS });
  // last known state of everyone, one binary frame
  const states = [];
  for (const o of room.clients.values()) if (o.lastState) states.push(o.lastState);
  if (states.length && c.ws.readyState === 1) c.ws.send(Buffer.concat(states), { binary: true });
  broadcastJson(room, { t: MSG.JOIN, player: c.info() });
  room.clients.set(id, c);
  c.room = room;
  log(`join  #${id} "${c.name}" ${carId} → ${mapId} (${room.clients.size}/${MAX_PLAYERS}) ip=${c.ip}`);
}

function onClose(c) {
  if (!clients.delete(c)) return;
  const room = c.room;
  if (room) {
    room.clients.delete(c.id);
    c.room = null;
    broadcastJson(room, { t: MSG.LEAVE, id: c.id });
    if (room.clients.size === 0) rooms.delete(room.mapId);
    const secs = Math.round((performance.now() - c.connectedAt) / 1000);
    log(`leave #${c.id} "${c.name}" ← ${room.mapId} (${room.clients.size}/${MAX_PLAYERS}) after ${secs}s, relayed ${c.relayed}, dropped ${c.dropped}`);
  }
  if (c.id) usedIds.delete(c.id);
}

// housekeeping: timeouts + ping table
const housekeeping = setInterval(() => {
  const now = performance.now();
  for (const c of clients) {
    const limit = c.room ? IDLE_TIMEOUT : HELLO_TIMEOUT;
    if (now - c.lastSeen > limit) {
      c.json({ t: MSG.ERROR, code: ERR.TIMEOUT, message: 'Spojení vypršelo.' });
      c.ws.terminate();
      onClose(c);
    }
  }
}, 1000);
const pingTable = setInterval(() => {
  for (const room of rooms.values()) {
    const p = [];
    for (const c of room.clients.values()) p.push([c.id, c.ping]);
    broadcastJson(room, { t: MSG.PINGS, p });
  }
}, 2000);

// =============================================================================================
// lifecycle
// =============================================================================================
let shuttingDown = false;
function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${sig}: shutting down (${clients.size} clients)`);
  clearInterval(housekeeping); clearInterval(pingTable);
  for (const c of clients) {
    c.json({ t: MSG.BYE, message: 'Server se restartuje, za chvíli se připoj znovu.' });
    c.ws.close(1001, 'shutdown');
  }
  httpServer.close(() => process.exit(0));
  httpServer.closeIdleConnections?.();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

httpServer.listen(PORT, HOST, () => {
  const hasDist = fs.existsSync(path.join(DIST, 'index.html'));
  log(`DRIVE LIKE G server on http://${HOST}:${PORT}  ws:/ws  dist=${DIST}${hasDist ? '' : ' (MISSING – API/WS only)'}`);
});
