/**
 * Anker Soundcore control protocol over RFCOMM (vendor UUID 0cf12d31-fac3-4553-bd80-d6832e7bXXXX,
 * the last four digits are the model, or plain SPP on older models).
 *
 * Written for Budslink from public notes in OpenSCQ30 and Gadgetbridge (no code copied, see NOTICE.md).
 *
 * To the device: 08 EE 00 00 00 <cat> <id> <len lo> <len hi> <body…> <sum>
 * From device:   09 FF 00 00 01 <cat> <id> <len lo> <len hi> <body…> <sum>
 * len counts the whole packet including the checksum; sum = low byte of the sum of all bytes before it.
 *
 * Models differ a lot. Battery and the "sound mode" command below follow the most common layout
 * (Life Q / Space / many Liberty models); anything else is logged for the Lab.
 */

export const SOUNDCORE_UUID_PREFIX = '0cf12d31-fac3-4553-bd80-d6832e7b';

export function encode(cat: number, id: number, body: ArrayLike<number> = []): Uint8Array {
  const len = 10 + body.length;
  const out = [0x08, 0xee, 0x00, 0x00, 0x00, cat & 0xff, id & 0xff, len & 0xff, (len >> 8) & 0xff];
  for (let i = 0; i < body.length; i++) out.push(body[i] & 0xff);
  let sum = 0;
  for (const b of out) sum = (sum + b) & 0xff;
  out.push(sum);
  return Uint8Array.from(out);
}

export interface ScMessage {
  cat: number;
  id: number;
  body: Uint8Array;
}

export class ScReassembler {
  private buf = new Uint8Array(0);
  push(chunk: Uint8Array): ScMessage[] {
    const m = new Uint8Array(this.buf.length + chunk.length);
    m.set(this.buf);
    m.set(chunk, this.buf.length);
    this.buf = m;
    const out: ScMessage[] = [];
    let pos = 0;
    while (pos + 10 <= this.buf.length) {
      if (!(this.buf[pos] === 0x09 && this.buf[pos + 1] === 0xff)) {
        pos++;
        continue;
      }
      const len = this.buf[pos + 7] | (this.buf[pos + 8] << 8);
      if (len < 10 || len > 2048) {
        pos++;
        continue;
      }
      if (pos + len > this.buf.length) break;
      out.push({ cat: this.buf[pos + 5], id: this.buf[pos + 6], body: this.buf.slice(pos + 9, pos + len - 1) });
      pos += len;
    }
    this.buf = this.buf.slice(pos);
    return out;
  }
}

export const scReq = {
  state: () => encode(0x01, 0x01),
  battery: () => encode(0x01, 0x03),
  charging: () => encode(0x01, 0x04),
  firmware: () => encode(0x01, 0x05),
  /** mode: 0 noise cancelling, 1 transparency, 2 normal. */
  soundMode: (mode: 0 | 1 | 2) => encode(0x06, 0x81, [mode, 0x00, 0x00, 0x00]),
};

export type ScEvent =
  | { kind: 'battery'; left: number | null; right: number | null; single: number | null }
  | { kind: 'charging'; left: boolean; right: boolean }
  | { kind: 'soundMode'; mode: number }
  | { kind: 'other'; cat: number; id: number; body: Uint8Array };

/** Soundcore reports battery in steps 0–5; shown as a percentage. */
const pct = (v: number) => (v <= 5 ? v * 20 : Math.min(v, 100));

export function scDecode(m: ScMessage): ScEvent {
  const b = m.body;
  if (m.cat === 0x01 && m.id === 0x03) {
    if (b.length === 1) return { kind: 'battery', left: null, right: null, single: pct(b[0]) };
    if (b.length >= 2) return { kind: 'battery', left: pct(b[0]), right: pct(b[1]), single: null };
  }
  if (m.cat === 0x01 && m.id === 0x04 && b.length >= 1) return { kind: 'charging', left: b[0] === 1, right: (b[1] ?? 0) === 1 };
  if (m.cat === 0x06 && m.id === 0x01 && b.length >= 1) return { kind: 'soundMode', mode: b[0] };
  return { kind: 'other', cat: m.cat, id: m.id, body: b };
}
