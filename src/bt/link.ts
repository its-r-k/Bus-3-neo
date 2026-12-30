/** RFCOMM link wrapper: one global native listener fanned out to open links. */

import type { PluginListenerHandle } from '@capacitor/core';
import { Bridge, type RfcommAttempt } from './bridge';
import { fromHex, toHex } from './hex';
import { log } from './log';

type DataFn = (bytes: Uint8Array) => void;
type CloseFn = (reason: string) => void;

const links = new Map<number, RfcommLink>();
let listeners: Promise<PluginListenerHandle[]> | null = null;

function ensureListeners() {
  if (listeners) return listeners;
  listeners = Promise.all([
    Bridge.addListener('rfcommData', (e) => links.get(e.id)?.handleData(fromHex(e.hex))),
    Bridge.addListener('rfcommClosed', (e) => {
      const l = links.get(e.id);
      links.delete(e.id);
      l?.handleClose(e.reason);
    }),
  ]);
  return listeners;
}

export class RfcommLink {
  private dataFns = new Set<DataFn>();
  private closeFns = new Set<CloseFn>();
  open = true;

  private constructor(public readonly id: number, public readonly address: string, public readonly tag: string, public readonly via: RfcommAttempt) {}

  static async open(address: string, attempts: RfcommAttempt[], tag: string): Promise<RfcommLink> {
    await ensureListeners();
    log('sys', tag, `opening RFCOMM to ${address}: ${attempts.map(describeAttempt).join(' → ')}`);
    const r = await Bridge.rfcommOpen({ address, attempts });
    const link = new RfcommLink(r.id, address, tag, attempts[r.attempt]);
    links.set(r.id, link);
    log('sys', tag, `link open via ${describeAttempt(attempts[r.attempt])}`);
    return link;
  }

  onData(fn: DataFn) {
    this.dataFns.add(fn);
    return () => this.dataFns.delete(fn);
  }

  onClose(fn: CloseFn) {
    this.closeFns.add(fn);
    return () => this.closeFns.delete(fn);
  }

  handleData(b: Uint8Array) {
    log('rx', this.tag, toHex(b, ' '));
    this.dataFns.forEach((f) => f(b));
  }

  handleClose(reason: string) {
    this.open = false;
    log('sys', this.tag, `link closed: ${reason}`);
    this.closeFns.forEach((f) => f(reason));
  }

  async write(b: Uint8Array) {
    if (!this.open) throw new Error('Link is closed');
    log('tx', this.tag, toHex(b, ' '));
    await Bridge.rfcommWrite({ id: this.id, hex: toHex(b) });
  }

  async close() {
    if (!this.open) return;
    this.open = false;
    links.delete(this.id);
    await Bridge.rfcommClose({ id: this.id }).catch(() => undefined);
    log('sys', this.tag, 'link closed by app');
  }
}

export function describeAttempt(a: RfcommAttempt): string {
  const what = a.uuid ? a.uuid.slice(0, 8) : `channel ${a.channel}`;
  return `${what} ${a.secure === false ? 'insecure' : 'secure'}`;
}
