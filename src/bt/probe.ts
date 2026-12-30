/**
 * Protocol discovery for devices nobody has documented (the Lab tab).
 *
 * Everything here only *asks* the device things: it opens links, sends the read-only "hello",
 * "battery" and "state" queries of the protocols we know, and records what comes back. It never
 * sends settings, and Budslink has no firmware-update code at all.
 */

import { Bridge, type BondedDevice, type GattService, isOtaService, std, uuidLabel } from './bridge';
import { sleep, toHex } from './hex';
import { RfcommLink } from './link';
import { log } from './log';
import * as oppo from './oppo';
import * as sc from './soundcore';

export interface ProbeResult {
  target: string;
  opened: boolean;
  protocol: 'oppo' | 'soundcore' | 'unknown' | null;
  bytes: number;
  note: string;
}

/** Waits for the next SDP answer for this device (or times out with what Android already had). */
export async function refreshUuids(address: string, fallback: string[]): Promise<string[]> {
  return new Promise((resolve) => {
    let done = false;
    let handle: { remove: () => Promise<void> } | null = null;
    const finish = (u: string[]) => {
      if (done) return;
      done = true;
      void handle?.remove();
      resolve(u.length ? u : fallback);
    };
    Bridge.addListener('uuids', (e) => {
      if (e.address === address) finish(e.uuids);
    }).then((h) => {
      handle = h;
      if (done) void h.remove();
    });
    Bridge.fetchUuids({ address }).catch(() => finish(fallback));
    setTimeout(() => finish(fallback), 6000);
  });
}

/** RFCOMM services worth trying: vendor-specific first, then Serial Port. Audio profiles are left to Android. */
export function rfcommCandidates(uuids: string[]): string[] {
  const lower = [...new Set(uuids.map((u) => u.toLowerCase()))];
  const vendor = lower.filter((u) => !u.endsWith('-0000-1000-8000-00805f9b34fb'));
  const spp = lower.includes(std('1101')) ? [std('1101')] : [];
  return [...vendor, ...spp];
}

async function listen(link: RfcommLink, ms: number): Promise<Uint8Array> {
  const chunks: number[] = [];
  const off = link.onData((b) => chunks.push(...b));
  await sleep(ms);
  off();
  return Uint8Array.from(chunks);
}

function classify(b: Uint8Array): ProbeResult['protocol'] {
  if (!b.length) return null;
  if (new sc.ScReassembler().push(b).length) return 'soundcore';
  if (new oppo.Reassembler().push(b).length) return 'oppo';
  return 'unknown';
}

/** Opens each candidate service, sends the known read-only queries and sees which one answers. */
export async function probeRfcomm(dev: BondedDevice, uuids: string[], onStep: (r: ProbeResult) => void): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const u of rfcommCandidates(uuids)) {
    const target = `${uuidLabel(u)} (${u.slice(0, 8)})`;
    let link: RfcommLink | null = null;
    try {
      link = await RfcommLink.open(dev.address, [{ uuid: u, secure: true }, { uuid: u, secure: false }], 'probe');
      const unprompted = await listen(link, 600);
      await link.write(oppo.req.hello());
      await sleep(150);
      await link.write(oppo.req.battery());
      const a = await listen(link, 900);
      let b = new Uint8Array(0);
      if (!a.length) {
        await link.write(sc.scReq.state());
        b = await listen(link, 900);
      }
      const all = Uint8Array.from([...unprompted, ...a, ...b]);
      const protocol = classify(all);
      const r: ProbeResult = {
        target,
        opened: true,
        protocol,
        bytes: all.length,
        note: protocol === 'oppo' ? 'Answers the realme/OnePlus/OPPO protocol' : protocol === 'soundcore' ? 'Answers the Soundcore protocol' : all.length ? `Sent data in an unknown format: ${toHex(all.slice(0, 24), ' ')}` : 'Opened, but stayed silent',
      };
      results.push(r);
      onStep(r);
    } catch (e) {
      const r: ProbeResult = { target, opened: false, protocol: null, bytes: 0, note: e instanceof Error ? e.message : String(e) };
      results.push(r);
      onStep(r);
    } finally {
      await link?.close();
    }
    await sleep(300);
  }
  return results;
}

/** Tries raw RFCOMM channels with no SDP record. Opens and closes only; may briefly drop call audio. */
export async function probeChannels(dev: BondedDevice, from: number, to: number, onStep: (r: ProbeResult) => void) {
  for (let ch = from; ch <= to; ch++) {
    let link: RfcommLink | null = null;
    try {
      link = await RfcommLink.open(dev.address, [{ channel: ch, secure: false }], 'probe');
      const got = await listen(link, 500);
      onStep({ target: `channel ${ch}`, opened: true, protocol: classify(got), bytes: got.length, note: got.length ? toHex(got.slice(0, 24), ' ') : 'Opened' });
    } catch {
      onStep({ target: `channel ${ch}`, opened: false, protocol: null, bytes: 0, note: 'Refused' });
    } finally {
      await link?.close();
    }
  }
}

export interface GattDump {
  id: number;
  services: GattService[];
  reads: Record<string, string>;
}

const PROP = { READ: 0x02, WRITE_NR: 0x04, WRITE: 0x08, NOTIFY: 0x10, INDICATE: 0x20 };

export function props(p: number): string {
  const out: string[] = [];
  if (p & PROP.READ) out.push('read');
  if (p & PROP.WRITE) out.push('write');
  if (p & PROP.WRITE_NR) out.push('write-no-resp');
  if (p & PROP.NOTIFY) out.push('notify');
  if (p & PROP.INDICATE) out.push('indicate');
  return out.join(', ');
}

/** Connects over BLE, reads every readable characteristic and subscribes to every notifying one. */
export async function dumpGatt(address: string): Promise<GattDump> {
  const r = await Bridge.gattConnect({ address });
  log('sys', 'gatt', `connected, ${r.services.length} services`);
  const reads: Record<string, string> = {};
  for (const s of r.services) {
    log('sys', 'gatt', `service ${s.uuid} ${uuidLabel(s.uuid)}`);
    for (const c of s.characteristics) {
      log('sys', 'gatt', `  char ${c.uuid} [${props(c.properties)}]`);
      if (isOtaService(s.uuid)) continue;
      if (c.properties & PROP.READ) {
        try {
          const v = await Bridge.gattRead({ id: r.id, service: s.uuid, characteristic: c.uuid });
          reads[c.uuid] = v.hex;
          log('rx', 'gatt', `  read ${c.uuid.slice(0, 8)} = ${v.hex}`);
        } catch (e) {
          log('err', 'gatt', `  read ${c.uuid.slice(0, 8)} failed: ${e instanceof Error ? e.message : e}`);
        }
      }
      if (c.properties & (PROP.NOTIFY | PROP.INDICATE)) {
        try {
          await Bridge.gattNotify({ id: r.id, service: s.uuid, characteristic: c.uuid, enable: true });
          log('sys', 'gatt', `  listening to ${c.uuid.slice(0, 8)}`);
        } catch (e) {
          log('err', 'gatt', `  notify ${c.uuid.slice(0, 8)} failed: ${e instanceof Error ? e.message : e}`);
        }
      }
    }
  }
  return { id: r.id, services: r.services, reads };
}

let gattLogHandle: Promise<{ remove: () => Promise<void> }> | null = null;
export function ensureGattLog() {
  if (!gattLogHandle) gattLogHandle = Bridge.addListener('gattNotify', (e) => log('rx', 'gatt', `${e.characteristic.slice(0, 8)}: ${e.hex}`));
}
