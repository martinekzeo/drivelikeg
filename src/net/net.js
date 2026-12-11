// Net – multiplayer client (see CONTRACTS.md "Multiplayer" and src/net/protocol.js for the wire format).
//
//   const net = new Net();                       // url: VITE_SERVER_URL, else same origin
//   await net.connect({ name, mapId, carId, tune })   // → { id }; rejects with Error(Czech message)
//   net.serverTime()                             // synced clock (s), monotonic
//   net.sendState(vehicle)                       // every frame; self-throttles to 20 Hz (+ instant on gear/flag change, ≤ 30 Hz)
//   net.on('join'|'leave'|'car'|'chat'|'state'|'disconnect'|'status'|'welcome'|'pings', fn)
//
// Events
//   status     { state: 'offline'|'connecting'|'online'|'error', message }   – feed ui.setNetStatus
//   welcome    { id, name, players }        – (re)connected; RemotePlayers resets on this
//   join       player { id, name, carId, tune, ping }
//   leave      player (same object, already removed from net.players)
//   car        player (carId/tune updated)
//   chat       { id, name, text, system }   – text is raw: escape (textContent) when rendering!
//   state      record (shared scratch object from protocol.createStateRecord – copy what you need)
//   pings      net.players
//   disconnect { message }                  – final (after the one reconnect attempt failed / server closed us)
//
// `net.players` holds the OTHER players only; your own entry is `net.self`.
import {
  PROTOCOL_VERSION, STATE_SIZE, MSG, ERR, CHAT_MAX,
  FLAG_LIGHTS, FLAG_HORN, FLAG_BRAKING, FLAG_REVERSE, FLAG_HANDBRAKE, FLAG_SKID,
  createStateRecord, encodeState, decodeState, sanitizeChat,
} from './protocol.js';

const CONNECT_TIMEOUT = 8000;
const SEND_INTERVAL = 1 / 20;   // s
const MIN_INTERVAL = 1 / 30;    // s – never faster than this (server clamps at 30/s)
const PING_FAST = 0.25;         // s, during the first few seconds (quick clock sync)
const PING_SLOW = 1.0;          // s
const SYNC_SAMPLES = 12;        // keep the last N (rtt, offset) samples, use the min-RTT one
const MSG_TEXT = {
  unreachable: 'Server je nedostupný. Zkontroluj připojení nebo to zkus později.',
  timeout: 'Server neodpovídá (vypršel časový limit).',
  noServer: 'Hra pro více hráčů tady není dostupná – chybí herní server.',
  lost: 'Spojení se serverem se přerušilo.',
  reconnecting: 'Spojení se přerušilo, připojuji znovu…',
  connecting: 'Připojuji k serveru…',
  online: 'Připojeno',
  offline: 'Offline',
};

const now = () => performance.now() / 1000;

/** Resolve { wsUrl, httpBase } from an explicit url / env / page location. null = no server here. */
function resolveServer(url) {
  let env = '';
  try { env = (import.meta.env && import.meta.env.VITE_SERVER_URL) || ''; } catch { /* not vite */ }
  let base = url || env;
  if (!base && typeof location !== 'undefined') {
    if (/\.github\.io$/i.test(location.hostname)) return null; // static hosting, no game server
    let dev = false;
    try { dev = !!(import.meta.env && import.meta.env.DEV); } catch { /* not vite */ }
    // vite dev server (npm run dev): the game server runs separately on :8787
    base = dev ? `${location.protocol}//${location.hostname}:8787` : location.origin;
  }
  if (!base) return null;
  let u;
  try { u = new URL(base, typeof location !== 'undefined' ? location.href : undefined); } catch { return null; }
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  const host = u.host;
  let p = u.pathname.replace(/\/+$/, '');
  const wsPath = p.endsWith('/ws') ? p : p + '/ws';
  const httpPath = p.endsWith('/ws') ? p.slice(0, -3) : p;
  return {
    wsUrl: `${secure ? 'wss' : 'ws'}://${host}${wsPath}`,
    httpBase: `${secure ? 'https' : 'http'}://${host}${httpPath}`,
  };
}

export class Net {
  constructor(url) {
    this.server = resolveServer(url);
    this.ws = null;
    this.connected = false;
    this.id = 0;
    this.self = null;
    this.players = new Map();
    this.ping = 0;               // ms, smoothed RTT
    this.status = { state: 'offline', message: this.server ? MSG_TEXT.offline : MSG_TEXT.noServer };
    this.stats = { sent: 0, recv: 0, sentBytes: 0, recvBytes: 0 };
    this._handlers = {};
    this._params = null;
    this._wantOnline = false;
    this._reconnecting = false;
    // clock
    this._offset = 0;            // applied offset (server − local), slewed
    this._offsetTarget = 0;
    this._synced = false;
    this._lastClock = 0;         // last value returned by serverTime()
    this._lastClockLocal = 0;
    this._samples = [];          // [{ rtt, offset, at }]
    this._pingTimer = 0;
    this._pingCount = 0;
    this._lastPing = 0;
    this._hb = 0;
    // state sending
    this._rec = createStateRecord();
    this._inRec = createStateRecord();
    this._buf = new ArrayBuffer(STATE_SIZE);
    this._dv = new DataView(this._buf);
    this._seq = 0;
    this._lastSend = -1;
    this._lastGear = 0;
    this._lastFlags = 0;
    this.flags = 0;              // extra flags the game may set (FLAG_LIGHTS…) – OR-ed in
    this.lights = false;         // convenience: headlights switched on by the player
    this.horn = false;
  }

  get available() { return !!this.server; }

  on(ev, fn) { (this._handlers[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { const a = this._handlers[ev]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  _emit(ev, arg) {
    const a = this._handlers[ev];
    if (!a) return;
    for (let i = 0; i < a.length; i++) {
      try { a[i](arg); } catch (e) { console.error(`[net] '${ev}' handler failed`, e); }
    }
  }
  _setStatus(state, message) {
    this.status = { state, message };
    this._emit('status', this.status);
  }

  // -------------------------------------------------------------------------------------------
  // clock
  // -------------------------------------------------------------------------------------------
  /** Shared clock in seconds. Local clock until the first sync; never goes backwards (small corrections are slewed). */
  serverTime() {
    const local = now();
    const dt = local - this._lastClockLocal;
    this._lastClockLocal = local;
    const diff = this._offsetTarget - this._offset;
    if (diff !== 0) {
      if (Math.abs(diff) > 1.0) this._offset = this._offsetTarget;            // huge (first sync / other server): jump
      else {
        const maxStep = Math.max(0, dt) * 0.05 + 0.0005;                      // slew ≤ 5 % of real time
        this._offset += diff > maxStep ? maxStep : diff < -maxStep ? -maxStep : diff;
      }
    }
    let t = local + this._offset;
    if (t < this._lastClock) {
      if (this._lastClock - t > 1.0) this._lastClock = t;                    // re-sync to a different server: accept
      else t = this._lastClock;
    }
    this._lastClock = t;
    return t;
  }

  _onPong(m) {
    const t1 = now();
    const t0 = Number(m.c), s = Number(m.s);
    if (!Number.isFinite(t0) || !Number.isFinite(s) || t1 < t0) return;
    const rtt = t1 - t0;
    const offset = s - (t0 + t1) / 2;
    const smp = this._samples;
    smp.push({ rtt, offset, at: t1 });
    if (smp.length > SYNC_SAMPLES) smp.shift();
    // NTP-style: trust the sample with the lowest RTT (least queueing asymmetry)
    let best = smp[0];
    for (let i = 1; i < smp.length; i++) if (smp[i].rtt < best.rtt) best = smp[i];
    this._offsetTarget = best.offset;
    if (!this._synced) { this._synced = true; this._offset = best.offset; }
    this.ping = this.ping ? this.ping * 0.8 + rtt * 1000 * 0.2 : rtt * 1000;
    if (this.self) this.self.ping = Math.round(this.ping);
  }

  _sendPing() {
    this._lastPing = now();
    this._sendJson({ t: MSG.PING, c: this._lastPing, rtt: Math.round(this.ping) });
    this._pingCount++;
  }

  // keepalive independent of the render loop (paused game / background tab still answers within the 10 s timeout)
  _startHeartbeat() {
    this._stopHeartbeat();
    this._hb = setInterval(() => {
      if (this.connected && now() - this._lastPing > 1.5) this._sendPing();
    }, 1000);
  }
  _stopHeartbeat() {
    if (this._hb) clearInterval(this._hb);
    this._hb = 0;
  }

  // -------------------------------------------------------------------------------------------
  // connection
  // -------------------------------------------------------------------------------------------
  /** → Promise<{ id }>. Rejects with Error whose message is Czech, ready for the UI. */
  connect({ name, mapId, carId, tune } = {}) {
    if (!this.server) {
      this._setStatus('offline', MSG_TEXT.noServer);
      return Promise.reject(new Error(MSG_TEXT.noServer));
    }
    this.disconnect(true);
    this._params = { name, mapId, carId, tune };
    this._wantOnline = true;
    this._setStatus('connecting', MSG_TEXT.connecting);
    const attempt = (this._attempt = (this._attempt || 0) + 1);
    return this._open().then(
      (r) => r,
      (err) => {
        if (attempt !== this._attempt) throw err; // superseded by a newer connect()
        this._wantOnline = false;
        this._setStatus('error', err.message);
        throw err;
      },
    );
  }

  _open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(this.server.wsUrl);
      } catch {
        reject(new Error(MSG_TEXT.unreachable));
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this._samples.length = 0;
      this._pingCount = 0;
      const timer = setTimeout(() => fail(new Error(MSG_TEXT.timeout)), CONNECT_TIMEOUT);
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.ws === ws) this.ws = null;
        try { ws.close(); } catch { /* ignore */ }
        reject(err);
      };
      ws.onopen = () => {
        const p = this._params;
        this._sendJson({ t: MSG.HELLO, name: p.name, mapId: p.mapId, carId: p.carId, tune: p.tune, version: PROTOCOL_VERSION });
        this._sendPing();
      };
      ws.onmessage = (e) => {
        this.stats.recv++;
        if (typeof e.data === 'string') {
          this.stats.recvBytes += e.data.length;
          let m;
          try { m = JSON.parse(e.data); } catch { return; }
          if (!settled) {
            if (m.t === MSG.ERROR) { fail(new Error(m.message || MSG_TEXT.unreachable)); return; }
            if (m.t === MSG.WELCOME) {
              settled = true;
              clearTimeout(timer);
              this._onWelcome(m);
              resolve({ id: this.id });
              return;
            }
          }
          this._onJson(m);
        } else {
          this.stats.recvBytes += e.data.byteLength;
          if (this.connected) this._onBinary(e.data);
        }
      };
      ws.onerror = () => { /* onclose follows */ };
      ws.onclose = () => {
        if (!settled) { fail(new Error(MSG_TEXT.unreachable)); return; }
        if (this.ws === ws) this._onDrop();
      };
    });
  }

  _onWelcome(m) {
    // reconnect: everybody from the old session leaves first
    for (const p of this.players.values()) this._emit('leave', p);
    this.players.clear();
    this.id = m.id;
    this.connected = true;
    this.self = { id: m.id, name: m.name, carId: this._params.carId, tune: this._params.tune, ping: Math.round(this.ping) };
    if (Number.isFinite(m.serverTime) && !this._synced) {
      // provisional offset until the first pong (assume half the handshake ≈ 0)
      this._offsetTarget = m.serverTime - now();
      this._offset = this._offsetTarget;
      this._synced = true;
    }
    this._startHeartbeat();
    this._setStatus('online', MSG_TEXT.online);
    this._emit('welcome', { id: m.id, name: m.name, players: m.players });
    for (const p of m.players || []) {
      this.players.set(p.id, p);
      this._emit('join', p);
    }
  }

  _onJson(m) {
    switch (m.t) {
      case MSG.PONG: this._onPong(m); break;
      case MSG.JOIN: {
        const p = m.player;
        if (!p || p.id === this.id) break;
        this.players.set(p.id, p);
        this._emit('join', p);
        this._emit('chat', { id: 0, name: '', text: `${p.name} se připojil(a).`, system: true });
        break;
      }
      case MSG.LEAVE: {
        const p = this.players.get(m.id);
        if (!p) break;
        this.players.delete(m.id);
        this._emit('leave', p);
        this._emit('chat', { id: 0, name: '', text: `${p.name} odešel/odešla.`, system: true });
        break;
      }
      case MSG.CAR: {
        const p = this.players.get(m.id);
        if (!p) break;
        p.carId = m.carId; p.tune = m.tune || {};
        this._emit('car', p);
        break;
      }
      case MSG.CHAT:
        this._emit('chat', { id: m.id | 0, name: String(m.name || ''), text: String(m.text || ''), system: !!m.system });
        break;
      case MSG.PINGS:
        if (Array.isArray(m.p)) {
          for (const [id, ms] of m.p) {
            const p = this.players.get(id);
            if (p) p.ping = ms;
          }
          this._emit('pings', this.players);
        }
        break;
      case MSG.BYE:
        this._byeMessage = m.message;
        break;
      case MSG.ERROR:
        this._byeMessage = m.message;
        break;
    }
  }

  _onBinary(buf) {
    const n = Math.floor(buf.byteLength / STATE_SIZE);
    if (!n) return;
    const dv = new DataView(buf);
    for (let i = 0; i < n; i++) {
      decodeState(dv, i * STATE_SIZE, this._inRec);
      if (this._inRec.id === this.id || !this.players.has(this._inRec.id)) continue;
      this._emit('state', this._inRec);
    }
  }

  _onDrop() {
    const wasOnline = this.connected;
    this.connected = false;
    this.ws = null;
    this._stopHeartbeat();
    if (!this._wantOnline) return;
    const msg = this._byeMessage;
    this._byeMessage = null;
    if (wasOnline && !this._reconnecting) {
      this._reconnecting = true;
      this._setStatus('connecting', MSG_TEXT.reconnecting);
      // short delay so a restarting server has a moment to come back
      setTimeout(() => {
        if (!this._wantOnline) { this._reconnecting = false; return; }
        this._open().then(
          () => { this._reconnecting = false; },
          (err) => {
            this._reconnecting = false;
            if (this._wantOnline) this._giveUp(msg || err.message || MSG_TEXT.lost);
          },
        );
      }, msg ? 2500 : 600);
      return;
    }
    this._giveUp(msg || MSG_TEXT.lost);
  }

  _giveUp(message) {
    this._wantOnline = false;
    for (const p of this.players.values()) this._emit('leave', p);
    this.players.clear();
    this._setStatus('error', message);
    this._emit('disconnect', { message });
  }

  /** Leave the server (no reconnect). Remote players get 'leave' events. */
  disconnect(silent = false) {
    this._wantOnline = false;
    this._reconnecting = false;
    this._stopHeartbeat();
    const ws = this.ws;
    this.ws = null;
    const was = this.connected;
    this.connected = false;
    if (ws) { try { ws.close(1000, 'bye'); } catch { /* ignore */ } }
    for (const p of this.players.values()) this._emit('leave', p);
    this.players.clear();
    this.id = 0;
    this.self = null;
    if (!silent) {
      this._setStatus('offline', this.server ? MSG_TEXT.offline : MSG_TEXT.noServer);
      if (was) this._emit('disconnect', { message: MSG_TEXT.offline });
    }
  }

  _sendJson(obj) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    const s = JSON.stringify(obj);
    ws.send(s);
    this.stats.sent++; this.stats.sentBytes += s.length;
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // per-frame
  // -------------------------------------------------------------------------------------------
  /** Call every frame (also keeps the clock sync / heartbeat running). */
  sendState(vehicle) {
    if (!this.connected) return;
    const t = now();
    // heartbeat + clock sync
    if (t >= this._pingTimer) {
      this._pingTimer = t + (this._pingCount < 12 ? PING_FAST : PING_SLOW);
      this._sendPing();
    }
    if (!vehicle) return;
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || ws.bufferedAmount > 32 * 1024) return; // congested: skip

    let flags = this.flags | 0;
    if (this.lights) flags |= FLAG_LIGHTS;
    if (this.horn) flags |= FLAG_HORN;
    if ((vehicle.brake || 0) > 0.05) flags |= FLAG_BRAKING;
    if (vehicle.gear === -1) flags |= FLAG_REVERSE;
    if (vehicle.handbrake || (vehicle.controls && vehicle.controls.handbrake)) flags |= FLAG_HANDBRAKE;
    const wheels = vehicle.wheels;
    if (wheels) {
      for (let i = 0; i < wheels.length; i++) if ((wheels[i].skid || 0) > 0.35) { flags |= FLAG_SKID; break; }
    }
    const since = t - this._lastSend;
    const urgent = (vehicle.gear !== this._lastGear || flags !== this._lastFlags) && since >= MIN_INTERVAL;
    if (since < SEND_INTERVAL && !urgent) return;
    // keep a steady 20 Hz cadence (no drift from frame timing), resync after gaps / urgent sends
    this._lastSend = urgent || since > SEND_INTERVAL * 2 ? t : this._lastSend + SEND_INTERVAL;
    this._lastGear = vehicle.gear;
    this._lastFlags = flags;

    const r = this._rec;
    const p = vehicle.position, q = vehicle.quaternion, v = vehicle.velocity, w = vehicle.angularVelocity;
    r.id = 0;
    r.seq = (this._seq = (this._seq + 1) & 0xffff);
    r.t = this.serverTime();
    r.px = p.x; r.py = p.y; r.pz = p.z;
    r.qx = q.x; r.qy = q.y; r.qz = q.z; r.qw = q.w;
    if (v) { r.vx = v.x; r.vy = v.y; r.vz = v.z; } else { r.vx = r.vy = r.vz = 0; }
    if (w) { r.wx = w.x; r.wy = w.y; r.wz = w.z; } else { r.wx = r.wy = r.wz = 0; }
    r.steer = vehicle.steerAngle || 0;
    r.rpm = vehicle.rpm || 0;
    r.gear = vehicle.gear || 0;
    r.throttle = vehicle.throttle || 0;
    r.brake = vehicle.brake || 0;
    r.flags = flags;
    for (let i = 0; i < 4; i++) r.wo[i] = wheels && wheels[i] ? wheels[i].offset || 0 : 0;
    encodeState(this._dv, 0, r);
    ws.send(this._buf);
    this.stats.sent++; this.stats.sentBytes += STATE_SIZE;
  }

  updateCar(carId, tune) {
    if (this._params) { this._params.carId = carId; this._params.tune = tune; }
    if (this.self) { this.self.carId = carId; this.self.tune = tune; }
    this._sendJson({ t: MSG.CAR, carId, tune });
  }

  /** Sends a chat line (trimmed to 140 chars). Returns false when not connected / empty. */
  sendChat(text) {
    const s = sanitizeChat(text).slice(0, CHAT_MAX);
    if (!s) return false;
    return this._sendJson({ t: MSG.CHAT, text: s });
  }

  /** → Promise<[{ mapId, players, max }]> (only rooms with players). Rejects with Czech message. */
  async listRooms() {
    if (!this.server) throw new Error(MSG_TEXT.noServer);
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 5000) : 0;
    try {
      const res = await fetch(`${this.server.httpBase}/api/rooms`, { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      if (!res.ok) throw new Error(String(res.status));
      const list = await res.json();
      return Array.isArray(list) ? list : [];
    } catch {
      throw new Error(MSG_TEXT.unreachable);
    } finally {
      clearTimeout(timer);
    }
  }
}

export { ERR, FLAG_LIGHTS, FLAG_HORN, FLAG_BRAKING, FLAG_REVERSE, FLAG_HANDBRAKE, FLAG_SKID };
