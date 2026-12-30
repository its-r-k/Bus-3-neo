/**
 * One connected device: picks the brand protocol, runs it, and exposes a plain state object
 * the UI renders. Every brand falls back to what Android itself knows (name, connection, the
 * battery level Android reads over HFP) and, for BLE devices, the standard Battery Service.
 */

import { Bridge, type BondedDevice, std } from './bridge';
import { detect, type Detection, VENDOR_APPS } from './detect';
import { log } from './log';
import { RfcommLink } from './link';
import { sleep, toHex } from './hex';
import * as oppo from './oppo';
import * as sc from './soundcore';

export interface Cell {
  level: number | null;
  charging: boolean;
}

export interface Control {
  id: string;
  label: string;
}

export interface DeviceState {
  address: string;
  name: string;
  detection: Detection;
  status: 'idle' | 'connecting' | 'connected' | 'limited' | 'error' | 'closed';
  message: string; // plain-language status line
  modelName: string;
  modelVerified: boolean;
  productId: string | null;
  firmware: string | null;
  androidBattery: number | null;
  bleBattery: number | null;
  left: Cell | null;
  right: Cell | null;
  case: Cell | null;
  wear: { left: string | null; right: string | null };
  noiseModes: Control[];
  smartLevel: string | null; // the level Smart ANC picked by itself
  noise: string | null;
  gameSupported: boolean;
  game: boolean | null;
  eqPresets: Control[];
  eq: string | null;
  canFind: boolean;
  finding: boolean;
  vendorApps: { pkg: string; name: string }[];
  updatedAt: number;
}

type Listener = (s: DeviceState) => void;

export class DeviceController {
  state: DeviceState;
  private subs = new Set<Listener>();
  private link: RfcommLink | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private unsub: (() => void)[] = [];
  private oppoModel: oppo.OppoModel | null = null;
  private oppoCaps: Uint8Array | null = null;
  private oppoRx = new oppo.Reassembler();
  private scRx = new sc.ScReassembler();
  private disposed = false;
  private reconnects = 0;

  constructor(private dev: BondedDevice) {
    const detection = detect(dev.name || dev.alias || '', dev.uuids);
    this.state = {
      address: dev.address,
      name: dev.alias || dev.name || dev.address,
      detection,
      status: 'idle',
      message: '',
      modelName: dev.alias || dev.name || 'Bluetooth device',
      modelVerified: false,
      productId: null,
      firmware: null,
      androidBattery: dev.battery >= 0 ? dev.battery : null,
      bleBattery: null,
      left: null,
      right: null,
      case: null,
      wear: { left: null, right: null },
      noiseModes: [],
      smartLevel: null,
      noise: null,
      gameSupported: false,
      game: null,
      eqPresets: [],
      eq: null,
      canFind: false,
      finding: false,
      vendorApps: VENDOR_APPS[detection.brand],
      updatedAt: Date.now(),
    };
  }

  subscribe(fn: Listener) {
    this.subs.add(fn);
    fn(this.state);
    return () => this.subs.delete(fn);
  }

  private set(p: Partial<DeviceState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...p, updatedAt: Date.now() };
    this.subs.forEach((f) => f(this.state));
  }

  // ---------------------------------------------------------------- connect

  async connect() {
    this.set({ status: 'connecting', message: 'Connecting…' });
    const h = await Bridge.addListener('battery', (e) => {
      if (e.address === this.dev.address && e.level >= 0) this.set({ androidBattery: e.level });
    });
    this.unsub.push(() => void h.remove());

    const proto = this.state.detection.protocol;
    try {
      if (proto === 'oppo') await this.withRetries(() => this.connectOppo());
      else if (proto === 'soundcore') await this.withRetries(() => this.connectSoundcore());
      else await this.connectGeneric();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log('err', 'connect', msg);
      // Fall back to what Android knows, so the user still sees the device and its battery.
      await this.connectGeneric(true);
      if (this.disposed) return;
      const apps = this.state.vendorApps.map((a) => a.name).join(' or ');
      this.set({
        status: 'limited',
        message:
          `Couldn't open the control link (${short(msg)}). Make sure the buds are connected for audio` +
          (apps ? `, and force-stop ${apps}, which can hold the link.` : '.'),
      });
    }
  }

  /**
   * The first socket often fails right after the vendor app lets go of the link, or while Android is
   * still setting up audio. Try a few rounds with growing pauses before giving up.
   */
  private async withRetries(open: () => Promise<void>) {
    const waits = [0, 1500, 3000, 5000];
    let last: unknown;
    for (let i = 0; i < waits.length; i++) {
      if (this.disposed) return;
      if (waits[i]) {
        this.set({ message: `Connecting… try ${i + 1} of ${waits.length}` });
        await sleep(waits[i]);
      }
      try {
        await open();
        return;
      } catch (e) {
        last = e;
        log('sys', 'connect', `try ${i + 1} failed`);
      }
    }
    throw last;
  }

  /** Called when an open link drops by itself: reconnect a few times, as the buds come back from the case. */
  private onLinkLost(reason: string) {
    this.link = null;
    if (this.disposed) return;
    if (this.reconnects >= 3) {
      this.set({ status: 'closed', message: `Link closed: ${reason}. Tap Refresh to connect again.` });
      return;
    }
    this.reconnects++;
    this.set({ status: 'connecting', message: `Link dropped (${reason}). Reconnecting…` });
    this.timers.forEach(clearInterval);
    this.timers = [];
    setTimeout(() => {
      if (this.disposed) return;
      const proto = this.state.detection.protocol;
      const go = proto === 'oppo' ? () => this.connectOppo() : () => this.connectSoundcore();
      this.withRetries(go).catch((e) => this.set({ status: 'closed', message: `Couldn't reconnect: ${short(e instanceof Error ? e.message : String(e))}. Tap Refresh to try again.` }));
    }, 2000);
  }

  private async connectGeneric(fallback = false) {
    try {
      const d = await Bridge.device({ address: this.dev.address });
      if (d.battery >= 0) this.set({ androidBattery: d.battery });
    } catch {
      /* ignore */
    }
    if (!fallback) {
      const why =
        this.state.detection.brand === 'jbl' || this.state.detection.brand === 'boat'
          ? `${this.state.detection.label} has not published its control protocol and nobody has decoded it openly yet. Battery comes from Android. Use the Lab tab to capture data so it can be added.`
          : 'No brand protocol is known for this device. Battery comes from Android when the device reports it.';
      this.set({ status: 'limited', message: why });
    }
    // Buds with a brand protocol keep their BLE side on another address, so only plain devices try it.
    if (this.state.detection.protocol === 'none' && (this.dev.type === 'le' || this.dev.type === 'dual')) void this.tryBleBattery();
  }

  /** Reads the standard BLE Battery Service, if the device has one on the same address. */
  private async tryBleBattery() {
    let id: number | null = null;
    try {
      const r = await withTimeout(Bridge.gattConnect({ address: this.dev.address }), 10000);
      id = r.id;
      const svc = r.services.find((s) => s.uuid === std('180f'));
      if (!svc) return;
      const v = await Bridge.gattRead({ id, service: std('180f'), characteristic: std('2a19') });
      const level = parseInt(v.hex.slice(0, 2), 16);
      if (level >= 0 && level <= 100) this.set({ bleBattery: level });
      log('sys', 'ble', `Battery Service says ${level}%`);
    } catch (e) {
      log('sys', 'ble', `no BLE battery: ${e instanceof Error ? e.message : e}`);
    } finally {
      if (id !== null) await Bridge.gattClose({ id }).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- realme / OnePlus / OPPO

  private async connectOppo() {
    const attempts = [
      { uuid: oppo.OPPO_UUID, secure: true },
      { uuid: oppo.OPPO_UUID, secure: false },
      { uuid: oppo.OPPO_UUID_ALT, secure: true },
      { uuid: oppo.OPPO_UUID_ALT, secure: false },
    ];
    const link = await RfcommLink.open(this.dev.address, attempts, 'oppo');
    if (this.disposed) {
      await link.close();
      return;
    }
    this.link = link;
    this.oppoRx = new oppo.Reassembler();
    if (!this.oppoModel) this.oppoModel = oppo.findOppoModel(this.state.name);
    this.applyOppoModel();
    this.unsub.push(link.onData((b) => this.onOppoData(b)));
    this.unsub.push(link.onClose((r) => this.onLinkLost(r)));
    this.set({ status: 'connected', message: 'Connected', canFind: true });

    const send = (b: Uint8Array) => link.write(b).catch((e) => log('err', 'oppo', String(e)));
    // Order and spacing follow captures of the vendor apps: hello first, then queries ~180 ms apart.
    await sleep(300);
    for (const b of [
      oppo.req.hello(),
      oppo.req.productId(),
      oppo.req.notifyCodes(),
      oppo.req.register([1, 2, 3]),
      oppo.req.features([oppo.Feature.GAME_MODE, oppo.Feature.GAME_MODE_MAIN, oppo.Feature.WEAR_DETECTION, oppo.Feature.DUAL_CONNECTION]),
      oppo.req.ancQuery(),
      oppo.req.battery(),
      oppo.req.firmware(),
      oppo.req.eqQuery(),
    ]) {
      if (!link.open) return;
      await send(b);
      await sleep(180);
    }
    this.reconnects = 0;
    this.timers.push(setInterval(() => link.open && send(oppo.req.battery()), 30000));
  }

  private applyOppoModel() {
    const m = this.oppoModel!;
    this.set({
      modelName: m.verified ? m.name : this.state.name,
      modelVerified: m.verified,
      noiseModes: m.noise.map((n) => ({ id: n.id, label: n.label })),
      eqPresets: m.eq.map((e) => ({ id: String(e.slot), label: e.label })),
    });
  }

  private onOppoData(b: Uint8Array) {
    for (const msg of this.oppoRx.push(b)) {
      const ev = oppo.decode(msg);
      if (!ev) continue;
      switch (ev.kind) {
        case 'battery': {
          const p: Partial<DeviceState> = {};
          for (const c of ev.cells) {
            // A bud in a closed case (or the case itself) can report "unknown"; keep the last reading.
            const prev = c.part === 1 ? this.state.left : c.part === 2 ? this.state.right : this.state.case;
            const cell = { level: c.level ?? prev?.level ?? null, charging: c.level === null ? prev?.charging ?? false : c.charging };
            if (c.part === 1) p.left = cell;
            else if (c.part === 2) p.right = cell;
            else p.case = cell;
          }
          this.set(p);
          break;
        }
        case 'product': {
          this.oppoModel = oppo.findOppoModel(this.state.name, ev.id);
          this.set({ productId: ev.id });
          this.applyOppoModel();
          break;
        }
        case 'capabilities':
          this.oppoCaps = ev.bits;
          break;
        case 'anc': {
          const mode = this.oppoModel && oppo.modeFromMask(this.oppoModel, ev.mask);
          if (mode) {
            if (mode.id === 'unknown' && !this.state.noiseModes.some((n) => n.id === `slot-${mode.slot}`))
              this.set({ noiseModes: [...this.state.noiseModes, { id: `slot-${mode.slot}`, label: mode.label }] });
            this.set({ noise: mode.id === 'unknown' ? `slot-${mode.slot}` : mode.id, smartLevel: mode.id === 'anc-smart' ? this.state.smartLevel : null });
          }
          break;
        }
        case 'smart':
          if (this.oppoModel) this.set({ smartLevel: oppo.smartLevelLabel(this.oppoModel, ev.mask) });
          break;
        case 'game':
          this.set({ gameSupported: true, game: ev.on });
          break;
        case 'wear': {
          const label = (p?: { inEar: boolean; outOfCase: boolean }) => (!p ? null : p.inEar ? 'In ear' : p.outOfCase ? 'Out of case' : 'In case');
          this.set({ wear: { left: label(ev.parts.find((x) => x.part === 1)), right: label(ev.parts.find((x) => x.part === 2)) } });
          break;
        }
        case 'features': {
          const g = ev.values[oppo.Feature.GAME_MODE_MAIN] ?? ev.values[oppo.Feature.GAME_MODE];
          if (g !== undefined) this.set({ gameSupported: true, game: g === 1 });
          break;
        }
        case 'eq': {
          const m = this.oppoModel;
          // Replies give the slot; some firmware gives the preset id (101…) instead.
          const slot = ev.value >= 100 ? ev.value - 101 : ev.value;
          if (m && m.eq.some((e) => e.slot === slot)) this.set({ eq: String(slot) });
          break;
        }
        case 'firmware':
          this.set({ firmware: ev.version });
          break;
        case 'time':
          void this.link?.write(oppo.req.timeReply(ev.seq));
          break;
        case 'ack':
          if (ev.status !== 0) log('err', 'oppo', `command 0x${ev.cmd.toString(16)} refused (status ${ev.status})`);
          break;
        default:
          break;
      }
    }
  }

  // ---------------------------------------------------------------- Soundcore

  private async connectSoundcore() {
    const vendor = this.dev.uuids.filter((u) => u.toLowerCase().startsWith(sc.SOUNDCORE_UUID_PREFIX));
    const spp = std('1101');
    const attempts = [
      ...vendor.flatMap((u) => [{ uuid: u, secure: true }, { uuid: u, secure: false }]),
      { uuid: spp, secure: true },
      { uuid: spp, secure: false },
    ];
    const link = await RfcommLink.open(this.dev.address, attempts, 'soundcore');
    if (this.disposed) {
      await link.close();
      return;
    }
    this.link = link;
    this.scRx = new sc.ScReassembler();
    this.unsub.push(link.onData((b) => this.onScData(b)));
    this.unsub.push(link.onClose((r) => this.onLinkLost(r)));
    this.set({
      status: 'connected',
      message: 'Connected. Soundcore models differ, so noise control is experimental: watch the Lab log if a mode does nothing.',
      noiseModes: [
        { id: 'anc', label: 'Noise Cancelling' },
        { id: 'transparency', label: 'Transparency' },
        { id: 'off', label: 'Normal' },
      ],
    });
    const send = (b: Uint8Array) => link.write(b).catch((e) => log('err', 'soundcore', String(e)));
    await sleep(300);
    for (const b of [sc.scReq.state(), sc.scReq.battery(), sc.scReq.charging(), sc.scReq.firmware()]) {
      if (!link.open) return;
      await send(b);
      await sleep(200);
    }
    this.timers.push(setInterval(() => link.open && send(sc.scReq.battery()), 30000));
  }

  private onScData(b: Uint8Array) {
    for (const m of this.scRx.push(b)) {
      const ev = sc.scDecode(m);
      if (ev.kind === 'battery') {
        if (ev.single !== null) this.set({ androidBattery: this.state.androidBattery, left: null, right: null, case: { level: ev.single, charging: false } });
        else
          this.set({
            left: { level: ev.left, charging: this.state.left?.charging ?? false },
            right: { level: ev.right, charging: this.state.right?.charging ?? false },
          });
      } else if (ev.kind === 'charging') {
        if (this.state.left) this.set({ left: { ...this.state.left, charging: ev.left } });
        if (this.state.right) this.set({ right: { ...this.state.right, charging: ev.right } });
      } else if (ev.kind === 'soundMode') {
        this.set({ noise: ev.mode === 0 ? 'anc' : ev.mode === 1 ? 'transparency' : 'off' });
      } else {
        log('sys', 'soundcore', `packet ${ev.cat.toString(16)}/${ev.id.toString(16)} (${ev.body.length} bytes) ${toHex(ev.body.slice(0, 48), ' ')}`);
      }
    }
  }

  // ---------------------------------------------------------------- actions

  async setNoise(id: string) {
    if (!this.link?.open) return;
    const brand = this.state.detection.protocol;
    if (brand === 'oppo' && this.oppoModel) {
      const slot = id.startsWith('slot-') ? Number(id.slice(5)) : this.oppoModel.noise.find((n) => n.id === id)?.slot;
      if (slot === undefined) return;
      this.set({ noise: id });
      await this.link.write(oppo.req.ancSet(slot));
      await sleep(400);
      await this.link.write(oppo.req.ancQuery());
    } else if (brand === 'soundcore') {
      const mode = id === 'anc' ? 0 : id === 'transparency' ? 1 : 2;
      this.set({ noise: id });
      await this.link.write(sc.scReq.soundMode(mode));
    }
  }

  async setGame(on: boolean) {
    if (!this.link?.open || this.state.detection.protocol !== 'oppo') return;
    const id = oppo.usesMainGameFeature(this.oppoCaps) ? oppo.Feature.GAME_MODE_MAIN : oppo.Feature.GAME_MODE;
    this.set({ game: on, gameSupported: true });
    await this.link.write(oppo.req.feature(id, on));
    await sleep(400);
    await this.link.write(oppo.req.features([id]));
  }

  async setEq(id: string) {
    if (!this.link?.open || this.state.detection.protocol !== 'oppo') return;
    this.set({ eq: id });
    await this.link.write(oppo.req.eqSet(Number(id)));
    await sleep(350);
    await this.link.write(oppo.req.eqQuery());
  }

  async find(on: boolean) {
    if (!this.link?.open || this.state.detection.protocol !== 'oppo') return;
    this.set({ finding: on });
    await this.link.write(oppo.req.findBuds(on));
  }

  async refresh() {
    if (!this.link?.open && this.state.detection.protocol !== 'none' && this.state.status !== 'connecting') {
      this.reconnects = 0;
      this.set({ status: 'connecting', message: 'Connecting…' });
      const go = this.state.detection.protocol === 'oppo' ? () => this.connectOppo() : () => this.connectSoundcore();
      await this.withRetries(go).catch((e) =>
        this.set({ status: 'limited', message: `Couldn't open the control link (${short(e instanceof Error ? e.message : String(e))}).` }),
      );
      return;
    }
    if (this.link?.open) {
      if (this.state.detection.protocol === 'oppo') {
        await this.link.write(oppo.req.battery());
        await sleep(150);
        await this.link.write(oppo.req.ancQuery());
      } else if (this.state.detection.protocol === 'soundcore') {
        await this.link.write(sc.scReq.battery());
      }
    }
    try {
      const d = await Bridge.device({ address: this.dev.address });
      if (d.battery >= 0) this.set({ androidBattery: d.battery });
    } catch {
      /* ignore */
    }
  }

  async dispose() {
    if (this.state.finding) await this.find(false).catch(() => undefined);
    this.disposed = true;
    this.timers.forEach(clearInterval);
    this.unsub.forEach((f) => f());
    const l = this.link;
    this.link = null;
    await l?.close();
  }
}

function short(m: string) {
  return m.length > 140 ? m.slice(0, 140) + '…' : m;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);
}
