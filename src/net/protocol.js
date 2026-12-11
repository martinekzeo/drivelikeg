// Wire protocol shared by the client (src/net/*) and the server (server/index.js imports this file).
// Plain ES module, no dependencies – it must run in the browser and in Node.
//
// Transport: one WebSocket at `/ws` (wss on 443 behind the proxy).
//   * JSON text frames  – control messages (see MSG below)
//   * binary frames     – player state, STATE_SIZE bytes per record; a frame may carry N records
//                         concatenated (the server sends the last state of every player on join).
//
// Binary state record (little-endian, 56 bytes):
//   off size  field
//    0   u8   type (= STATE_TYPE)
//    1   u16  player id (client sends 0, the server stamps the sender's id)
//    3   u16  seq (wraps)
//    5   f64  t – sender's net.serverTime() when sampled (s)
//   13   3×f32 position (m, CoM)
//   25   4×i16 quaternion x,y,z,w × 32767 (normalised, w >= 0)
//   33   3×i16 linear velocity × 100 (m/s, ±327)
//   39   3×i16 angular velocity × 1000 (rad/s, ±32)
//   45   i8   steerAngle / STEER_RANGE × 127
//   46   u16  rpm
//   48   i8   gear (-1 R, 0 N, 1..n)
//   49   u8   throttle × 255
//   50   u8   brake × 255
//   51   u8   flags (FLAG_*)
//   52   4×i8 wheel suspension offsets × 400 (m, ±0.317), order FL FR RL RR
//   56

export const PROTOCOL_VERSION = 1;
export const MAX_PLAYERS = 16;
export const STATE_TYPE = 1;
export const STATE_SIZE = 56;
export const STEER_RANGE = 0.8; // rad mapped to ±127
export const NAME_MAX = 16;
export const CHAT_MAX = 140;

export const FLAG_LIGHTS = 1;
export const FLAG_HORN = 2;
export const FLAG_BRAKING = 4;
export const FLAG_REVERSE = 8;
export const FLAG_HANDBRAKE = 16;
export const FLAG_SKID = 32;

/** Error codes sent by the server ({ t: 'error', code, message }) – message is Czech, ready to show. */
export const ERR = {
  FULL: 'full',
  VERSION: 'version',
  BAD: 'bad',
  SERVER_FULL: 'server_full',
  SHUTDOWN: 'shutdown',
  TIMEOUT: 'timeout',
};

/** Plain record used by encodeState / decodeState (reuse one instance – no allocations). */
export function createStateRecord() {
  return {
    id: 0, seq: 0, t: 0,
    px: 0, py: 0, pz: 0,
    qx: 0, qy: 0, qz: 0, qw: 1,
    vx: 0, vy: 0, vz: 0,
    wx: 0, wy: 0, wz: 0,
    steer: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, flags: 0,
    wo: [0, 0, 0, 0],
  };
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const i16 = (v, scale) => clamp(Math.round((v || 0) * scale), -32767, 32767);
const i8 = (v, scale) => clamp(Math.round((v || 0) * scale), -127, 127);

/** Write `r` into DataView `dv` at byte offset `o`. */
export function encodeState(dv, o, r) {
  dv.setUint8(o, STATE_TYPE);
  dv.setUint16(o + 1, r.id & 0xffff, true);
  dv.setUint16(o + 3, r.seq & 0xffff, true);
  dv.setFloat64(o + 5, r.t, true);
  dv.setFloat32(o + 13, r.px, true);
  dv.setFloat32(o + 17, r.py, true);
  dv.setFloat32(o + 21, r.pz, true);
  // normalise + canonical sign (w >= 0) so the i16 quantisation is well conditioned
  let { qx, qy, qz, qw } = r;
  let n = Math.hypot(qx, qy, qz, qw) || 1;
  if (qw < 0) n = -n;
  dv.setInt16(o + 25, i16(qx / n, 32767), true);
  dv.setInt16(o + 27, i16(qy / n, 32767), true);
  dv.setInt16(o + 29, i16(qz / n, 32767), true);
  dv.setInt16(o + 31, i16(qw / n, 32767), true);
  dv.setInt16(o + 33, i16(r.vx, 100), true);
  dv.setInt16(o + 35, i16(r.vy, 100), true);
  dv.setInt16(o + 37, i16(r.vz, 100), true);
  dv.setInt16(o + 39, i16(r.wx, 1000), true);
  dv.setInt16(o + 41, i16(r.wy, 1000), true);
  dv.setInt16(o + 43, i16(r.wz, 1000), true);
  dv.setInt8(o + 45, i8(r.steer, 127 / STEER_RANGE));
  dv.setUint16(o + 46, clamp(Math.round(r.rpm || 0), 0, 65535), true);
  dv.setInt8(o + 48, clamp(Math.round(r.gear || 0), -127, 127));
  dv.setUint8(o + 49, clamp(Math.round((r.throttle || 0) * 255), 0, 255));
  dv.setUint8(o + 50, clamp(Math.round((r.brake || 0) * 255), 0, 255));
  dv.setUint8(o + 51, r.flags & 0xff);
  for (let i = 0; i < 4; i++) dv.setInt8(o + 52 + i, i8(r.wo[i], 400));
}

/** Read the record at byte offset `o` into `r` (returns r). */
export function decodeState(dv, o, r) {
  r.id = dv.getUint16(o + 1, true);
  r.seq = dv.getUint16(o + 3, true);
  r.t = dv.getFloat64(o + 5, true);
  r.px = dv.getFloat32(o + 13, true);
  r.py = dv.getFloat32(o + 17, true);
  r.pz = dv.getFloat32(o + 21, true);
  let qx = dv.getInt16(o + 25, true), qy = dv.getInt16(o + 27, true);
  let qz = dv.getInt16(o + 29, true), qw = dv.getInt16(o + 31, true);
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  r.qx = qx / n; r.qy = qy / n; r.qz = qz / n; r.qw = qw / n;
  if (n === 1 && qw === 0 && qx === 0 && qy === 0 && qz === 0) r.qw = 1;
  r.vx = dv.getInt16(o + 33, true) / 100;
  r.vy = dv.getInt16(o + 35, true) / 100;
  r.vz = dv.getInt16(o + 37, true) / 100;
  r.wx = dv.getInt16(o + 39, true) / 1000;
  r.wy = dv.getInt16(o + 41, true) / 1000;
  r.wz = dv.getInt16(o + 43, true) / 1000;
  r.steer = dv.getInt8(o + 45) * (STEER_RANGE / 127);
  r.rpm = dv.getUint16(o + 46, true);
  r.gear = dv.getInt8(o + 48);
  r.throttle = dv.getUint8(o + 49) / 255;
  r.brake = dv.getUint8(o + 50) / 255;
  r.flags = dv.getUint8(o + 51);
  for (let i = 0; i < 4; i++) r.wo[i] = dv.getInt8(o + 52 + i) / 400;
  return r;
}

/**
 * Server-side sanity check of one record (finite numbers, sane magnitudes).
 * Returns true when the record may be relayed.
 */
export function validState(dv, o) {
  if (dv.getUint8(o) !== STATE_TYPE) return false;
  const t = dv.getFloat64(o + 5, true);
  if (!Number.isFinite(t)) return false;
  for (let k = 13; k < 25; k += 4) {
    const v = dv.getFloat32(o + k, true);
    if (!Number.isFinite(v) || v > 1e6 || v < -1e6) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// JSON control messages ({ t: type, … })
//
// client → server
//   hello { name, mapId, carId, tune, version }   first message, must arrive within 5 s
//   ping  { c: clientTime (s), rtt?: ms }          time sync + keepalive (≥ every 2 s)
//   car   { carId, tune }                          changed car / tune
//   chat  { text }
//
// server → client
//   welcome { id, players: [{ id, name, carId, tune, ping }], serverTime, max, name }  (name = sanitised own name)
//   error   { code: ERR.*, message }               then the socket is closed
//   pong    { c, s: serverTime }
//   join    { player: { id, name, carId, tune, ping } }
//   leave   { id }
//   car     { id, carId, tune }
//   chat    { id, name, text, system? }            system = server notice (id 0)
//   pings   { p: [[id, ms], …] }                   every 2 s
//   bye     { message }                            server shutting down
// ---------------------------------------------------------------------------------------------
export const MSG = {
  HELLO: 'hello', PING: 'ping', CAR: 'car', CHAT: 'chat',
  WELCOME: 'welcome', ERROR: 'error', PONG: 'pong', JOIN: 'join', LEAVE: 'leave', PINGS: 'pings', BYE: 'bye',
};

// ---------------------------------------------------------------------------------------------
// sanitising (used by the server; the client uses it for its own echo)
// ---------------------------------------------------------------------------------------------
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

export function sanitizeName(name) {
  let s = typeof name === 'string' ? name : '';
  s = s.normalize('NFC').replace(/<[^>]*>/g, '').replace(CTRL, '').replace(/[<>&"'`\\]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, NAME_MAX).join('').trim();
  return s;
}

export function sanitizeChat(text) {
  let s = typeof text === 'string' ? text : '';
  s = s.normalize('NFC').replace(CTRL, ' ').replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, CHAT_MAX).join('').trim();
  return s;
}

export function sanitizeId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{1,24}$/i.test(id) ? id : null;
}

const TUNE_NUM = {
  tint: [0, 1], rideHeight: [-0.06, 0.04], camber: [0, 8],
  rimStyle: [0, 63, true], engine: [0, 3, true], weight: [0, 2, true], tyres: [0, 2, true],
  suspension: [0, 2, true], brakes: [0, 2, true], gearing: [-1, 1],
};

/** Keeps only primitive, bounded values; known keys are clamped; ≤ 32 keys. */
export function sanitizeTune(tune) {
  const out = {};
  if (!tune || typeof tune !== 'object' || Array.isArray(tune)) return out;
  let n = 0;
  for (const k of Object.keys(tune)) {
    if (n >= 32) break;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,23}$/.test(k)) continue;
    let v = tune[k];
    const lim = TUNE_NUM[k];
    if (lim) {
      v = Number(v);
      if (!Number.isFinite(v)) continue;
      v = clamp(v, lim[0], lim[1]);
      if (lim[2]) v = Math.round(v);
    } else if (k === 'paint' || k === 'rimColor' || /Color$/.test(k)) {
      if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) continue;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
    } else if (typeof v === 'string') {
      if (v.length > 32 || !/^[\w#.,: -]*$/.test(v)) continue;
    } else if (typeof v !== 'boolean') continue;
    out[k] = v;
    n++;
  }
  return out;
}
