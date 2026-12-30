/**
 * The control protocol used by realme, OnePlus and OPPO earbuds (realme Link / HeyMelody apps),
 * spoken over a classic Bluetooth RFCOMM channel with service UUID 0000079A-D102-11E1-9B23-00025B00A5A5.
 *
 * Written for Budslink from public interoperability notes. Facts about the wire format come from
 * Gadgetbridge (OppoHeadphonesProtocol), RealmePods and QuickBuds; no code was copied. See NOTICE.md.
 *
 * Frame:  AA <len> <slice> 00 <cmd lo> <cmd hi> <seq> <payloadLen lo> <payloadLen hi> <payload…>
 *   len   = number of bytes after the length field (7-bit groups, low first, for long frames)
 *   slice = 0 for a whole frame; 1/2/3 = first/middle/last piece of a long frame (then one extra
 *           sequence byte follows the 00); 8 = whole frame (seen on some realme pushes)
 * Replies use the request command with the top bit set (0x0106 → 0x8106) and start with a status
 * byte, 0 meaning OK. Unsolicited updates arrive as command 0x0204 with a one-byte topic first.
 */

import { leUint } from './hex';

export const OPPO_UUID = '0000079a-d102-11e1-9b23-00025b00a5a5';
export const OPPO_UUID_ALT = '00001107-d102-11e1-9b23-00025b00a5a5';

export const Cmd = {
  HELLO: 0x0100,
  PRODUCT_ID: 0x0103,
  FIRMWARE: 0x0105,
  BATTERY: 0x0106,
  WEAR: 0x0109,
  ANC_QUERY: 0x010c,
  FEATURES_QUERY: 0x010d,
  EQ_QUERY: 0x010f,
  NOTIFY_CODES: 0x0200,
  REGISTER_ONE: 0x0201,
  PUSH: 0x0204,
  REGISTER: 0x0205,
  FIND_BUDS: 0x0400,
  FEATURE_SET: 0x0403,
  ANC_SET: 0x0404,
  EQ_SET: 0x0406,
  TIME_REQUEST: 0x0500,
  FEATURE_PUSH: 0x0503,
  EQ_PUSH: 0x0504,
} as const;

export const Feature = {
  WEAR_DETECTION: 0x04,
  GAME_MODE: 0x06,
  VOICE_BOOST: 0x09,
  DUAL_CONNECTION: 0x11,
  HI_RES: 0x18,
  WIND_NOISE: 0x1a,
  SPATIAL_AUDIO: 0x1b,
  GAME_MODE_MAIN: 0x28,
} as const;

export interface OppoMessage {
  cmd: number;
  seq: number;
  payload: Uint8Array;
}

function encodeLen(v: number): number[] {
  const out: number[] = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

export function encode(cmd: number, seq: number, payload: ArrayLike<number> = []): Uint8Array {
  const body = [cmd & 0xff, (cmd >> 8) & 0xff, seq & 0xff, payload.length & 0xff, (payload.length >> 8) & 0xff];
  for (let i = 0; i < payload.length; i++) body.push(payload[i] & 0xff);
  const inner = [0x00, 0x00, ...body];
  return Uint8Array.from([0xaa, ...encodeLen(inner.length), ...inner]);
}

/** Turns arbitrary RFCOMM read chunks into whole messages; skips noise and re-syncs on 0xAA. */
export class Reassembler {
  private buf = new Uint8Array(0);
  private slices: number[] | null = null;

  push(chunk: Uint8Array): OppoMessage[] {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    this.buf = merged;
    const out: OppoMessage[] = [];
    let pos = 0;
    while (pos < this.buf.length) {
      if (this.buf[pos] !== 0xaa) {
        pos++;
        continue;
      }
      // length: up to 3 bytes, 7 bits each
      let len = 0;
      let lenBytes = 0;
      let complete = false;
      for (let i = 0; i < 3 && pos + 1 + i < this.buf.length; i++) {
        const b = this.buf[pos + 1 + i];
        len |= (b & 0x7f) << (7 * i);
        lenBytes++;
        if ((b & 0x80) === 0) {
          complete = true;
          break;
        }
      }
      if (!complete) {
        if (this.buf.length - pos >= 4) {
          pos++; // three continuation bytes: noise
          continue;
        }
        break; // wait for more bytes
      }
      if (len < 2 || len > 4096) {
        pos++;
        continue;
      }
      const end = pos + 1 + lenBytes + len;
      if (end > this.buf.length) break;
      const body = this.buf.subarray(pos + 1 + lenBytes, end);
      pos = end;
      const msg = this.body(body);
      if (msg) out.push(msg);
    }
    this.buf = this.buf.slice(pos);
    return out;
  }

  private body(b: Uint8Array): OppoMessage | null {
    const slice = b[0];
    // 1/2/3 are pieces of a long frame; anything else (0, 4 on realme, 8) is a whole frame.
    if (slice !== 1 && slice !== 2 && slice !== 3) return parseMessage(b.subarray(2));
    if (b.length < 3) return null;
    if (slice === 1) {
      this.slices = Array.from(b.subarray(3));
      return null;
    }
    if ((slice === 2 || slice === 3) && this.slices) {
      this.slices.push(...b.subarray(3));
      if (slice === 3) {
        const whole = Uint8Array.from(this.slices);
        this.slices = null;
        return parseMessage(whole);
      }
    }
    return null;
  }
}

function parseMessage(d: Uint8Array): OppoMessage | null {
  if (d.length < 5) return null;
  const cmd = d[0] | (d[1] << 8);
  const seq = d[2];
  const declared = d[3] | (d[4] << 8);
  // Some realme firmware under-reports the length of the 0x8100 reply, so keep any tail bytes.
  const payload = cmd === 0x8100 ? d.slice(5) : d.slice(5, 5 + Math.min(declared, d.length - 5));
  return { cmd, seq, payload };
}

// ------------------------------------------------------------------ requests

let seqCounter = 1;
const nextSeq = () => (seqCounter = (seqCounter + 1) & 0xff || 1);

export const req = {
  hello: () => encode(Cmd.HELLO, nextSeq()),
  productId: () => encode(Cmd.PRODUCT_ID, nextSeq()),
  notifyCodes: () => encode(Cmd.NOTIFY_CODES, nextSeq()),
  /** Subscribe to pushes: 1 battery, 2 wear, 3 noise control. */
  register: (codes: number[] = [1, 2, 3]) => encode(Cmd.REGISTER, nextSeq(), [codes.length, ...codes]),
  registerOne: (code: number) => encode(Cmd.REGISTER_ONE, nextSeq(), [code]),
  battery: () => encode(Cmd.BATTERY, 0xf0),
  firmware: () => encode(Cmd.FIRMWARE, nextSeq()),
  ancQuery: () => encode(Cmd.ANC_QUERY, nextSeq(), [1, 1]),
  features: (ids: number[]) => encode(Cmd.FEATURES_QUERY, nextSeq(), [ids.length, ...ids]),
  eqQuery: () => encode(Cmd.EQ_QUERY, nextSeq()),
  /** Select a noise-control slot (one bit per slot). */
  ancSet: (slot: number) => {
    const bytes = new Array(Math.floor(slot / 8) + 1).fill(0);
    bytes[Math.floor(slot / 8)] = 1 << (slot % 8);
    return encode(Cmd.ANC_SET, nextSeq(), [1, 1, ...bytes]);
  },
  feature: (id: number, on: boolean) => encode(Cmd.FEATURE_SET, nextSeq(), [id, on ? 1 : 0]),
  eqSet: (slot: number) => encode(Cmd.EQ_SET, nextSeq(), [slot]),
  findBuds: (on: boolean) => encode(Cmd.FIND_BUDS, nextSeq(), [on ? 1 : 0]),
  timeReply: (seq: number) => {
    const s = Math.floor(Date.now() / 1000);
    return encode(0x8500, seq, [0, s & 0xff, (s >> 8) & 0xff, (s >> 16) & 0xff, (s >>> 24) & 0xff]);
  },
};

// ------------------------------------------------------------------ replies

export interface BatteryCell {
  part: 1 | 2 | 3; // left, right, case
  level: number | null; // null: not reported (e.g. bud in a closed case)
  charging: boolean;
}

export type OppoEvent =
  | { kind: 'battery'; cells: BatteryCell[] }
  | { kind: 'anc'; mask: number }
  | { kind: 'smart'; mask: number } // level Smart ANC picked by itself
  | { kind: 'game'; on: boolean }
  | { kind: 'features'; values: Record<number, number> }
  | { kind: 'eq'; value: number }
  | { kind: 'product'; id: string }
  | { kind: 'firmware'; version: string }
  | { kind: 'capabilities'; bits: Uint8Array }
  | { kind: 'ack'; cmd: number; status: number }
  | { kind: 'time'; seq: number }
  | { kind: 'wear'; parts: { part: number; inEar: boolean; outOfCase: boolean }[] }
  | { kind: 'unknown'; cmd: number; payload: Uint8Array };

function pairs(p: Uint8Array): [number, number][] | null {
  if (p.length < 1) return null;
  const n = p[0];
  if (n === 0 || p.length < 1 + n * 2) return null;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) out.push([p[1 + i * 2], p[2 + i * 2]]);
  return out;
}

function battery(p: Uint8Array): BatteryCell[] | null {
  const list = pairs(p);
  if (!list) return null;
  const cells: BatteryCell[] = [];
  for (const [part, raw] of list) {
    if (part < 1 || part > 3) continue;
    const lvl = raw & 0x7f;
    cells.push({ part: part as 1 | 2 | 3, level: raw === 0xff || lvl > 100 || lvl === 0 ? null : lvl, charging: lvl <= 100 && (raw & 0x80) !== 0 });
  }
  return cells;
}

function anc(d: Uint8Array): OppoEvent | null {
  if (d.length < 3) return null;
  if (d[0] === 1 && d[1] === 1) return { kind: 'anc', mask: leUint(d, 2, 4) };
  if (d[0] === 4 && d[1] === 1) return { kind: 'smart', mask: leUint(d, 2, 4) };
  return null;
}

function ok(p: Uint8Array): Uint8Array | null {
  return p.length > 0 && p[0] === 0 ? p.subarray(1) : null;
}

export function decode(m: OppoMessage): OppoEvent | null {
  const p = m.payload;
  switch (m.cmd) {
    case 0x8100:
      return p.length > 1 && p[0] === 0 ? { kind: 'capabilities', bits: p.slice(1) } : null;
    case 0x8103: {
      if (p.length < 4 || p[0] !== 0) return null;
      const raw = p[1] | (p[2] << 8) | (p[3] << 16);
      return { kind: 'product', id: raw.toString(16).toUpperCase().padStart(6, '0') };
    }
    case 0x8105: {
      if (p.length < 3 || p[0] !== 0) return null;
      let text = new TextDecoder().decode(p.subarray(2)).replace(/\0+$/, '').trim();
      const t = text.split(',').map((s) => s.trim());
      // Triplets of (part, type, value); type 2 is firmware. realme repeats a dotted version per part.
      const fw: string[] = [];
      for (let i = 0; i + 2 < t.length; i += 3) if (t[i + 1] === '2' && ['1', '2', '3'].includes(t[i])) fw.push(t[i + 2]);
      if (fw.length) text = fw.find((v) => v.includes('.')) ?? fw.join('.');
      return { kind: 'firmware', version: text };
    }
    case 0x8106: {
      const s = ok(p);
      const cells = s && battery(s);
      return cells ? { kind: 'battery', cells } : null;
    }
    case 0x810c: {
      const s = ok(p);
      return s ? anc(s) : null;
    }
    case 0x810d: {
      const s = ok(p);
      const list = s && pairs(s);
      return list ? { kind: 'features', values: Object.fromEntries(list) } : null;
    }
    case 0x810f: {
      const s = ok(p);
      return s && s.length ? { kind: 'eq', value: s[0] } : null;
    }
    case Cmd.PUSH: {
      if (!p.length) return null;
      const rest = p.subarray(1);
      if (p[0] === 1) {
        const cells = battery(rest);
        return cells ? { kind: 'battery', cells } : null;
      }
      if (p[0] === 2) {
        const list = pairs(rest);
        return list
          ? { kind: 'wear', parts: list.map(([part, st]) => ({ part, outOfCase: (st & 1) !== 0, inEar: (st & 2) !== 0 })) }
          : null;
      }
      if (p[0] === 3) return anc(rest);
      if (p[0] === 5 && rest.length) return { kind: 'game', on: rest[0] === 1 };
      return { kind: 'unknown', cmd: m.cmd, payload: p };
    }
    case Cmd.FEATURE_PUSH: {
      const list = pairs(p);
      return list ? { kind: 'features', values: Object.fromEntries(list) } : null;
    }
    case Cmd.EQ_PUSH:
      return p.length ? { kind: 'eq', value: p[0] } : null;
    case Cmd.TIME_REQUEST:
      return { kind: 'time', seq: m.seq };
    default:
      if ((m.cmd & 0xff00) === 0x8400 && p.length) return { kind: 'ack', cmd: m.cmd & 0x7fff, status: p[0] };
      return { kind: 'unknown', cmd: m.cmd, payload: p };
  }
}

/** Capability bit 49 (0x0423/0x012B) means the model uses feature 0x28 for game mode. */
export function usesMainGameFeature(bits: Uint8Array | null): boolean {
  if (!bits) return false;
  const byte = Math.floor(49 / 8);
  return byte < bits.length && ((bits[byte] >> (49 % 8)) & 1) === 1;
}

// ------------------------------------------------------------------ models

export interface NoiseMode {
  id: 'off' | 'transparency' | 'anc' | 'anc-mild' | 'anc-moderate' | 'anc-max' | 'anc-smart';
  label: string;
  slot: number;
}

export interface EqPreset {
  slot: number;
  label: string;
}

export interface OppoModel {
  name: string;
  productIds: string[];
  namePattern: RegExp;
  noise: NoiseMode[];
  eq: EqPreset[];
  verified: boolean; // modes taken from a published, tested model table
}

const REALME_EQ: EqPreset[] = [
  { slot: 0, label: 'Nature Balance' },
  { slot: 1, label: 'Bass Boost' },
  { slot: 2, label: 'Clear Vocals' },
  { slot: 3, label: 'Clear Bass' },
];

const AIR7_NOISE: NoiseMode[] = [
  { id: 'off', label: 'Off', slot: 0 },
  { id: 'transparency', label: 'Transparency', slot: 1 },
  { id: 'anc-mild', label: 'ANC Mild', slot: 2 },
  { id: 'anc-max', label: 'ANC Max', slot: 3 },
  { id: 'anc-moderate', label: 'ANC Moderate', slot: 4 },
  { id: 'anc-smart', label: 'Smart ANC', slot: 5 },
];

/** Most realme/OPPO/OnePlus buds with ANC put Off, Transparency and ANC in slots 0, 1 and 3. */
const DEFAULT_NOISE: NoiseMode[] = [
  { id: 'off', label: 'Off', slot: 0 },
  { id: 'transparency', label: 'Transparency', slot: 1 },
  { id: 'anc', label: 'Noise Cancelling', slot: 3 },
];

export const OPPO_MODELS: OppoModel[] = [
  { name: 'realme Buds Air 7 Pro', productIds: ['064C12'], namePattern: /buds\s*air\s*7\s*pro/i, noise: AIR7_NOISE, eq: REALME_EQ, verified: true },
  { name: 'realme Buds Air 7', productIds: ['064812'], namePattern: /buds\s*air\s*7(?!\s*pro)/i, noise: AIR7_NOISE, eq: REALME_EQ, verified: true },
];

export function genericOppoModel(name: string): OppoModel {
  return { name: name || 'realme / OnePlus / OPPO buds', productIds: [], namePattern: /.^/, noise: DEFAULT_NOISE, eq: /realme/i.test(name) ? REALME_EQ : [], verified: false };
}

export function findOppoModel(name: string, productId?: string | null): OppoModel {
  if (productId) {
    const byId = OPPO_MODELS.find((m) => m.productIds.includes(productId.toUpperCase()));
    if (byId) return byId;
  }
  return OPPO_MODELS.find((m) => m.namePattern.test(name)) ?? genericOppoModel(name);
}

/** Reads the active noise mode from a slot mask; prefers the specific ANC level over plain "ANC". */
/** Name of the ANC level that Smart ANC chose by itself (e.g. "Mild"). */
export function smartLevelLabel(model: OppoModel, mask: number): string | null {
  if (!mask) return null;
  const slot = 31 - Math.clz32(mask & -mask);
  const m = model.noise.find((n) => n.slot === slot && n.id.startsWith('anc-') && n.id !== 'anc-smart');
  return m ? m.label.replace(/^ANC\s*/, '') : null;
}

export function modeFromMask(model: OppoModel, mask: number): NoiseMode | { id: 'unknown'; label: string; slot: number } | null {
  if (!mask) return null;
  const slot = 31 - Math.clz32(mask & -mask);
  return model.noise.find((m) => m.slot === slot) ?? { id: 'unknown', label: `Mode slot ${slot}`, slot };
}
