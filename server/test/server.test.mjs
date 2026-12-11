// Headless server test: node server/test/server.test.mjs [distDir]
// Starts server/index.js on a random port and checks the protocol, limits, time sync, static hosting and CPU load.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION, STATE_SIZE, MAX_PLAYERS, createStateRecord, encodeState, decodeState,
} from '../../src/net/protocol.js';
import { Net } from '../../src/net/net.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(process.argv[2] || path.join(HERE, '..', '..', 'dist'));
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const WSURL = `ws://127.0.0.1:${PORT}/ws`;
const EPOCH = Date.UTC(2026, 0, 1) / 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}

// ------------------------------------------------------------------ raw client helper
class TC {
  constructor(label) {
    this.label = label;
    this.msgs = [];
    this.bins = [];
    this.closed = false;
  }
  open() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(WSURL);
      this.ws.on('open', res);
      this.ws.on('error', rej);
      this.ws.on('message', (d, bin) => {
        if (bin) this.bins.push(Buffer.from(d));
        else this.msgs.push(JSON.parse(d.toString()));
      });
      this.ws.on('close', (code) => { this.closed = true; this.closeCode = code; });
    });
  }
  json(o) { this.ws.send(JSON.stringify(o)); }
  async hello(name, mapId = 'city', extra = {}) {
    await this.open();
    this.json({ t: 'hello', name, mapId, carId: 'kite', tune: { paint: '#ff0000', evil: '<script>', engine: 99 }, version: PROTOCOL_VERSION, ...extra });
    const m = await this.wait((m) => m.t === 'welcome' || m.t === 'error');
    if (m.t === 'welcome') { this.id = m.id; this.name = m.name; }
    return m;
  }
  async wait(pred, ms = 2000) {
    const t0 = Date.now();
    for (;;) {
      const i = this.msgs.findIndex(pred);
      if (i >= 0) return this.msgs.splice(i, 1)[0];
      if (Date.now() - t0 > ms) return null;
      await sleep(5);
    }
  }
  close() { try { this.ws.close(); } catch { /* */ } }
}

function stateBuf(px, t = 1) {
  const r = createStateRecord();
  r.t = t; r.px = px; r.py = 2; r.pz = -3; r.qx = 0; r.qy = 0.3826834; r.qz = 0; r.qw = 0.9238795;
  r.vx = 12.34; r.vy = 0; r.vz = -5.5; r.wy = 0.5; r.steer = 0.2; r.rpm = 5432; r.gear = 3; r.throttle = 0.5;
  r.brake = 0; r.flags = 5; r.wo = [0.01, -0.02, 0.03, 0];
  const b = new ArrayBuffer(STATE_SIZE);
  encodeState(new DataView(b), 0, r);
  return Buffer.from(b);
}

function get(p, headers = {}, method = 'GET') {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', rej);
    req.end();
  });
}

// ------------------------------------------------------------------ start server
const srv = spawn(process.execPath, [path.join(HERE, '..', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DIST_DIR: DIST },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; });
srv.stderr.on('data', (d) => { srvLog += d; });
for (let i = 0; i < 100; i++) {
  try { const r = await get('/healthz'); if (r.status === 200) break; } catch { /* not yet */ }
  await sleep(50);
}

try {
  // ---------------------------------------------------------------- HTTP
  {
    const h = await get('/healthz');
    check(h.status === 200 && JSON.parse(h.body).ok === true, 'GET /healthz');
    const hasDist = fs.existsSync(path.join(DIST, 'index.html'));
    if (hasDist) {
      const idx = await get('/', { 'accept-encoding': 'gzip, br' });
      check(idx.status === 200 && /text\/html/.test(idx.headers['content-type']), 'GET / → index.html', idx.headers['content-type']);
      check(idx.headers['cache-control'] === 'no-cache', 'index.html no-cache', idx.headers['cache-control']);
      const html = idx.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(idx.body).toString()
        : idx.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(idx.body).toString() : idx.body.toString();
      const asset = /(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/.exec(html);
      check(!!asset, 'index.html references a hashed JS asset', asset && asset[1]);
      if (asset) {
        const a = await get('/' + asset[1], { 'accept-encoding': 'gzip' });
        check(a.status === 200 && /javascript/.test(a.headers['content-type']), 'JS asset served with JS MIME', a.headers['content-type']);
        check(/immutable/.test(a.headers['cache-control'] || ''), 'hashed asset long cache', a.headers['cache-control']);
        check(a.headers['content-encoding'] === 'gzip', 'JS gzip (on the fly or precompressed)', `${a.body.length} B`);
        const raw = await get('/' + asset[1]);
        check(!raw.headers['content-encoding'] && raw.body.length > a.body.length, 'no encoding without Accept-Encoding');
        const nm = await get('/' + asset[1], { 'if-none-match': a.headers.etag });
        check(nm.status === 304, 'ETag → 304');
        const hd = await get('/' + asset[1], {}, 'HEAD');
        check(hd.status === 200 && hd.body.length === 0, 'HEAD');
      }
      // MIME of audio types (temporary file)
      const ogg = path.join(DIST, '__nettest.ogg');
      fs.writeFileSync(ogg, Buffer.alloc(2000, 1));
      const o = await get('/__nettest.ogg');
      check(o.status === 200 && o.headers['content-type'] === 'audio/ogg', '.ogg MIME', o.headers['content-type']);
      const rg = await get('/__nettest.ogg', { range: 'bytes=100-199' });
      check(rg.status === 206 && rg.body.length === 100, 'Range request → 206');
      fs.unlinkSync(ogg);
    } else {
      console.log('SKIP  static checks (no index.html in ' + DIST + ')');
    }
    for (const p of ['/../package.json', '/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/server/index.js', '/assets/..%5c..%5cpackage.json', '/%00']) {
      const r = await get(p);
      const leaked = /"name"|import http/.test(r.body.toString());
      check(!leaked && r.status >= 400 || (!leaked && r.status === 200 && /<html/i.test(r.body.toString())), `no traversal: ${p}`, String(r.status));
    }
    const nf = await get('/nope.js');
    check(nf.status === 404, '404 for missing file');
  }

  // ---------------------------------------------------------------- 6 clients: welcome / join / names
  const names = ['<b>Pepa</b>\u0007', 'Pepa', 'a'.repeat(40), '   ', 'Žluťoučký kůň 🐎', 'Eva‮'];
  const cs = [];
  for (let i = 0; i < 6; i++) {
    const c = new TC('c' + i);
    const w = await c.hello(names[i]);
    check(w && w.t === 'welcome' && w.players.length === i, `client ${i} welcome with ${i} existing players`, w && `id=${w.id} name="${w.name}"`);
    cs.push(c);
  }
  check(cs[0].name === 'Pepa', 'HTML/control chars stripped from name', cs[0].name);
  check(cs[1].name === 'Pepa 2', 'duplicate name gets suffix', cs[1].name);
  check([...cs[2].name].length === 16, 'name capped to 16 chars', cs[2].name);
  check(/^Řidič \d+$/.test(cs[3].name), 'empty name → default', cs[3].name);
  check(cs[5].name === 'Eva', 'bidi control stripped', JSON.stringify(cs[5].name));
  {
    const j = await cs[0].wait((m) => m.t === 'join' && m.player.id === cs[5].id);
    check(!!j, 'existing client got join of a later client');
    check(j && j.player.tune.paint === '#ff0000' && j.player.tune.engine === 3 && !('evil' in j.player.tune), 'tune sanitised', j && JSON.stringify(j.player.tune));
    const rooms = JSON.parse((await get('/api/rooms')).body);
    check(rooms.length === 1 && rooms[0].mapId === 'city' && rooms[0].players === 6 && rooms[0].max === MAX_PLAYERS, 'GET /api/rooms', JSON.stringify(rooms));
  }

  // ---------------------------------------------------------------- state relay
  {
    for (const c of cs) c.bins.length = 0;
    cs[0].ws.send(stateBuf(123.5, 42.25));
    await sleep(100);
    const got = cs.slice(1).every((c) => c.bins.length === 1);
    check(got, 'state relayed to the 5 others');
    check(cs[0].bins.length === 0, 'state not echoed to sender');
    const r = decodeState(new DataView(cs[3].bins[0].buffer, cs[3].bins[0].byteOffset, STATE_SIZE), 0, createStateRecord());
    check(r.id === cs[0].id && r.px === 123.5 && r.t === 42.25 && Math.abs(r.vx - 12.34) < 0.01 && r.gear === 3 && r.rpm === 5432
      && Math.abs(r.qy - 0.3826834) < 1e-4 && Math.abs(r.steer - 0.2) < 0.01 && r.flags === 5 && Math.abs(r.wo[1] + 0.02) < 0.003,
    'state decoded intact with sender id', `id=${r.id} px=${r.px} vx=${r.vx} qy=${r.qy.toFixed(5)} steer=${r.steer.toFixed(3)}`);
    // invalid sizes / NaN dropped
    for (const c of cs) c.bins.length = 0;
    cs[0].ws.send(Buffer.alloc(40));
    const bad = stateBuf(NaN);
    cs[0].ws.send(bad);
    cs[0].ws.send(Buffer.alloc(STATE_SIZE * 2));
    await sleep(100);
    check(cs[1].bins.length === 0, 'wrong size / NaN states dropped');
  }

  // ---------------------------------------------------------------- rate limit
  {
    await sleep(1000); // refill bucket
    for (const c of cs) c.bins.length = 0;
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) cs[1].ws.send(stateBuf(i, i));
    await sleep(300);
    const el = (performance.now() - t0) / 1000;
    const n = cs[2].bins.length;
    check(n <= 10 + 30 * el + 1 && n >= 8, 'rate limit (burst 10, 30/s)', `200 sent → ${n} relayed in ${el.toFixed(2)} s`);
  }

  // ---------------------------------------------------------------- chat
  {
    await sleep(3100); // refill chat bucket
    cs[2].json({ t: 'chat', text: '  ahoj <img src=x onerror=alert(1)>\u0000\u0007 ' + 'x'.repeat(200) });
    const m = await cs[4].wait((m) => m.t === 'chat' && m.id === cs[2].id);
    check(!!m && [...m.text].length === 140, 'chat relayed, capped at 140', m && `${[...m.text].length} chars`);
    check(!!m && !/[\u0000-\u001f]/.test(m.text) && m.name === cs[2].name, 'chat control chars stripped, name attached');
    // burst: 3 more allowed? (bucket had 3, used 1 → 2 left)
    for (let i = 0; i < 5; i++) cs[3].json({ t: 'chat', text: 'spam ' + i });
    await sleep(200);
    const delivered = cs[4].msgs.filter((m) => m.t === 'chat' && m.id === cs[3].id).length;
    const warn = cs[3].msgs.filter((m) => m.t === 'chat' && m.system).length;
    check(delivered === 3 && warn === 2, 'chat rate limit 1/s burst 3', `delivered ${delivered}, warnings ${warn}`);
  }

  // ---------------------------------------------------------------- car change
  {
    cs[4].json({ t: 'car', carId: 'brute', tune: { paint: '#00ff00', rimStyle: 2 } });
    const m = await cs[0].wait((m) => m.t === 'car' && m.id === cs[4].id);
    check(!!m && m.carId === 'brute' && m.tune.paint === '#00ff00', 'car change broadcast');
    cs[4].json({ t: 'car', carId: '../../etc', tune: {} });
    const m2 = await cs[0].wait((m) => m.t === 'car' && m.id === cs[4].id, 300);
    check(!m2, 'invalid carId ignored');
  }

  // ---------------------------------------------------------------- leave
  {
    cs[5].close();
    const m = await cs[0].wait((m) => m.t === 'leave' && m.id === cs[5].id);
    check(!!m, 'leave broadcast on close');
  }

  // ---------------------------------------------------------------- join late → gets last states
  {
    cs[0].ws.send(stateBuf(7, 99)); // fresh lastState (bucket refilled)
    await sleep(50);
    const late = new TC('late');
    await late.hello('Late');
    await sleep(100);
    const total = late.bins.reduce((a, b) => a + b.length, 0);
    check(total >= STATE_SIZE && total % STATE_SIZE === 0, 'late joiner gets last states in one frame', `${total / STATE_SIZE} states`);
    late.close();
  }

  // ---------------------------------------------------------------- version / bad hello / room full
  {
    const v = new TC('v');
    const m = await v.hello('Old', 'city', { version: 0 });
    check(m && m.t === 'error' && m.code === 'version' && /obnov/.test(m.message), 'old version rejected (Czech)', m && m.message);
    const b = new TC('b');
    const m2 = await b.hello('Bad', '../x');
    check(m2 && m2.t === 'error' && m2.code === 'bad', 'bad mapId rejected');
    const full = [];
    for (let i = 0; i < MAX_PLAYERS; i++) { const c = new TC('f' + i); await c.hello('F' + i, 'coast'); full.push(c); }
    const x = new TC('x');
    const m3 = await x.hello('Extra', 'coast');
    check(m3 && m3.t === 'error' && m3.code === 'full' && /plná/.test(m3.message), 'room full rejected (Czech)', m3 && m3.message);
    await sleep(100);
    check(x.closed, 'rejected socket closed');
    for (const c of full) c.close();
  }

  // ---------------------------------------------------------------- Net client (real src/net/net.js) + time sync
  {
    const net = new Net(BASE);
    const statuses = [];
    net.on('status', (s) => statuses.push(s.state));
    const joins = [];
    net.on('join', (p) => joins.push(p));
    const { id } = await net.connect({ name: 'NetClient', mapId: 'city', carId: 'kite', tune: {} });
    check(id > 0 && net.connected && statuses.includes('online'), 'Net.connect resolves', `id=${id}`);
    check(joins.length === 5, 'Net emits join for existing players', String(joins.length));
    const rooms = await net.listRooms();
    check(rooms.some((r) => r.mapId === 'city'), 'Net.listRooms');
    // run the ping loop for ~3 s
    const fakeVehicle = {
      position: { x: 1, y: 2, z: 3 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, velocity: { x: 0, y: 0, z: -20 },
      angularVelocity: { x: 0, y: 0, z: 0 }, steerAngle: 0, rpm: 3000, gear: 2, throttle: 1, brake: 0, wheels: [{}, {}, {}, {}],
    };
    for (const c of cs) c.bins.length = 0;
    const t0 = performance.now();
    let last = -Infinity, backwards = 0;
    while (performance.now() - t0 < 3000) {
      net.sendState(fakeVehicle);
      const st = net.serverTime();
      if (st < last) backwards++;
      last = st;
      await sleep(16);
    }
    const sent = cs[0].bins.length;
    check(sent >= 55 && sent <= 63, 'Net.sendState throttled to ~20 Hz', `${sent} states in 3 s`);
    check(backwards === 0, 'serverTime() monotonic');
    // accuracy against the true server clock (same machine → same epoch clock)
    const errs = [];
    for (let i = 0; i < 20; i++) {
      const truth = (performance.timeOrigin + performance.now()) / 1000 - EPOCH;
      errs.push(Math.abs(net.serverTime() - truth) * 1000);
      await sleep(10);
    }
    const errMax = Math.max(...errs);
    check(errMax < 5, 'time sync error < 5 ms', `max ${errMax.toFixed(2)} ms, ping ${net.ping.toFixed(1)} ms`);
    // chat via Net
    const chatP = new Promise((r) => net.on('chat', (m) => { if (!m.system && m.id === cs[0].id) r(m); }));
    await sleep(1100);
    cs[0].json({ t: 'chat', text: 'čau Net' });
    const cm = await Promise.race([chatP, sleep(1000).then(() => null)]);
    check(cm && cm.text === 'čau Net', 'Net receives chat');
    // states received through Net
    let got = 0;
    net.on('state', (r) => { if (r.id === cs[0].id) got++; });
    cs[0].ws.send(stateBuf(1, 1000));
    await sleep(100);
    check(got === 1, 'Net emits state for a remote player');
    net.disconnect();
    check(!net.connected && net.status.state === 'offline', 'Net.disconnect');
  }

  // ---------------------------------------------------------------- reconnect once on drop (server kills idle client)
  {
    const n2 = new Net(BASE);
    const ev = [];
    n2.on('status', (s) => ev.push(s.state));
    await n2.connect({ name: 'Recon', mapId: 'city', carId: 'kite', tune: {} });
    const firstId = n2.id;
    n2.ws.close(); // simulate a network drop (not via disconnect())
    await sleep(1500);
    check(n2.connected && n2.id !== firstId && ev.join(',').includes('online,connecting,online'), 'Net reconnects once after a drop', ev.join(','));
    n2.disconnect();
    const nX = new Net(`http://127.0.0.1:${PORT + 1}`);
    const t0 = performance.now();
    let msg = '';
    try { await nX.connect({ name: 'X', mapId: 'city', carId: 'kite', tune: {} }); } catch (e) { msg = e.message; }
    check(/nedostupný/.test(msg), 'unreachable server → Czech error', `${msg} (${(performance.now() - t0).toFixed(0)} ms)`);
  }

  // ---------------------------------------------------------------- idle timeout (10 s)
  const idle = new TC('idle');
  await idle.hello('Idle');
  const idleStart = performance.now();

  // ---------------------------------------------------------------- CPU: 16 clients × 20 Hz
  {
    for (const c of cs) c.close();
    await sleep(300);
    const load = [];
    for (let i = 0; i < 15; i++) { const c = new TC('L' + i); await c.hello('Load' + i, 'load'); load.push(c); }
    load.push(idle); // 16th client in another room is fine; load room has 15 senders + receivers
    const h0 = JSON.parse((await get('/healthz')).body);
    const T = 8000;
    const t0 = performance.now();
    // one more sender in the same room so it is 16 × 20 Hz
    const c16 = new TC('L15'); await c16.hello('Load15', 'load');
    const senders = [...load.slice(0, 15), c16];
    let k = 0, next = performance.now(), ticks = 0;
    const timer = setInterval(() => {               // Windows timers are coarse: schedule by clock
      while (performance.now() >= next) {
        next += 50; k++; ticks++;
        for (const c of senders) c.ws.send(stateBuf(k, k));
      }
      for (const c of load) c.bins.length = 0;
      c16.bins.length = 0;
    }, 5);
    while (performance.now() - t0 < T) {
      // keep alive
      for (const c of load) c.json({ t: 'ping', c: 0 });
      c16.json({ t: 'ping', c: 0 });
      await sleep(1000);
    }
    clearInterval(timer);
    const h1 = JSON.parse((await get('/healthz')).body);
    const el = performance.now() - t0;
    const cpu = (h1.cpuMs - h0.cpuMs) / el * 100;
    const hz = ticks / (el / 1000);
    console.log(`INFO  CPU with 16 clients × ${hz.toFixed(1)} Hz (${Math.round(16 * 15 * hz)} relayed msgs/s): ${cpu.toFixed(1)} % of one core, rss ${h1.rssMB} MB`);
    check(cpu < 25, 'server CPU budget', `${cpu.toFixed(1)} %`);
    for (const c of load) if (c !== idle) c.close();
    c16.close();
  }

  // idle client never sent anything after hello except the pings above; wait for the 30 s timeout
  {
    const since = performance.now() - idleStart;
    // pings stopped at the end of the CPU test; wait up to 13 s more
    const t0 = performance.now();
    while (!idle.closed && performance.now() - t0 < 33000) await sleep(100);
    const err = idle.msgs.find((m) => m.t === 'error' && m.code === 'timeout');
    check(idle.closed && !!err, 'idle client dropped after 30 s', `${((performance.now() - t0) / 1000).toFixed(1)} s after last ping (${(since / 1000).toFixed(1)} s total)`);
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  // graceful shutdown
  srv.kill('SIGTERM');
  await new Promise((r) => { srv.on('exit', r); setTimeout(r, 4000); });
  console.log('---- server log (tail) ----');
  console.log(srvLog.trim().split('\n').slice(-8).join('\n'));
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
}
