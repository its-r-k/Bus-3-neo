/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Battery,
  BatteryCharging,
  Bluetooth,
  BluetoothOff,
  ChevronLeft,
  ChevronRight,
  Copy,
  FlaskConical,
  Gamepad2,
  Headphones,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Speaker,
  Trash2,
  Volume2,
  Wind,
  AlertTriangle,
  ExternalLink,
  Send,
} from 'lucide-react';
import { motion } from 'motion/react';
import { Bridge, isNative, uuidLabel, type BondedDevice, type BleScanResult } from './bt/bridge';
import { DeviceController, type Cell, type DeviceState } from './bt/controller';
import { detect } from './bt/detect';
import { clearLog, getLog, logText, onLog, log } from './bt/log';
import { RfcommLink } from './bt/link';
import { fromHex } from './bt/hex';
import * as oppo from './bt/oppo';
import * as sc from './bt/soundcore';
import { dumpGatt, ensureGattLog, probeChannels, probeRfcomm, refreshUuids, type ProbeResult } from './bt/probe';

const ACCENT = '#00FFD1';

// ------------------------------------------------------------------ small pieces

const Card = ({ title, children, right }: { title?: string; children: React.ReactNode; right?: React.ReactNode }) => (
  <section className="bg-white/5 backdrop-blur-xl border border-white/10 p-5 rounded-[2rem]">
    {(title || right) && (
      <div className="flex items-center justify-between mb-4">
        {title && <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{title}</h3>}
        {right}
      </div>
    )}
    {children}
  </section>
);

const Pill = ({ children, tone = 'slate' }: { children: React.ReactNode; tone?: 'slate' | 'green' | 'amber' | 'red' }) => {
  const c = {
    slate: 'bg-white/10 text-slate-300',
    green: 'bg-emerald-500/15 text-emerald-300',
    amber: 'bg-amber-500/15 text-amber-300',
    red: 'bg-red-500/15 text-red-300',
  }[tone];
  return <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${c}`}>{children}</span>;
};

function BatteryTile({ label, cell, sub }: { label: string; cell: Cell | null; sub?: string | null }) {
  const v = cell?.level ?? null;
  return (
    <div className="flex-1 p-3 bg-black/20 rounded-2xl border border-white/10 flex flex-col gap-2 min-w-[5.5rem]">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">{label}</span>
        {cell?.charging ? <BatteryCharging className="w-4 h-4 text-emerald-400" /> : <Battery className="w-4 h-4 text-slate-500" />}
      </div>
      <span className="text-2xl font-mono font-bold">{v === null ? '–' : `${v}%`}</span>
      <div className="h-1 bg-zinc-800 rounded-full overflow-hidden">
        <motion.div initial={{ width: 0 }} animate={{ width: `${v ?? 0}%` }} className={`h-full ${v !== null && v < 20 ? 'bg-red-500' : 'bg-emerald-500'}`} />
      </div>
      {sub && <span className="text-[10px] text-slate-500">{sub}</span>}
    </div>
  );
}

interface BtnProps {
  children: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  small?: boolean;
}

const Btn: React.FC<BtnProps> = ({ children, onClick, active, disabled, small }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    aria-pressed={active}
    className={`${small ? 'px-3 py-2 text-xs' : 'px-4 py-3 text-sm'} rounded-2xl border font-semibold transition-colors disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00FFD1] ${
      active ? 'text-black border-transparent' : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
    }`}
    style={active ? { backgroundColor: ACCENT } : undefined}
  >
    {children}
  </button>
);

function Toggle({ label, sub, on, onChange, icon: Icon }: { label: string; sub?: string; on: boolean; onChange: (v: boolean) => void; icon: any }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="w-full flex items-center justify-between p-4 bg-black/20 rounded-2xl border border-white/10"
    >
      <span className="flex items-center gap-3 text-left">
        <Icon className={`w-5 h-5 ${on ? 'text-[#00FFD1]' : 'text-slate-500'}`} />
        <span>
          <span className="block text-sm font-medium text-slate-200">{label}</span>
          {sub && <span className="block text-[11px] text-slate-500">{sub}</span>}
        </span>
      </span>
      <span className={`w-10 h-5 rounded-full relative ${on ? 'bg-[#00FFD1]' : 'bg-slate-700'}`}>
        <motion.span animate={{ x: on ? 22 : 2 }} className="absolute top-1 left-0 w-3 h-3 bg-white rounded-full" />
      </span>
    </button>
  );
}

const noiseIcon = (id: string) => (id === 'off' ? Volume2 : id === 'transparency' ? Wind : ShieldCheck);

// ------------------------------------------------------------------ device panel

interface Actions {
  setNoise: (id: string) => void;
  setGame: (on: boolean) => void;
  setEq: (id: string) => void;
  find: (on: boolean) => void;
  refresh: () => void;
  openApp: (pkg: string) => void;
}

function DevicePanel({ s, a }: { s: DeviceState; a: Actions }) {
  const hasBuds = s.left || s.right;
  const androidOnly = !hasBuds && !s.case;
  const statusTone = s.status === 'connected' ? 'green' : s.status === 'connecting' ? 'slate' : s.status === 'error' || s.status === 'closed' ? 'red' : 'amber';
  return (
    <div className="space-y-5">
      <Card>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-white">{s.name}</h2>
            <p className="text-xs text-slate-400 mt-1">
              {s.detection.label}
              {s.modelVerified ? ` · ${s.modelName}` : ''}
              {s.firmware ? ` · firmware ${s.firmware}` : ''}
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              <Pill tone={statusTone}>{s.status === 'limited' ? 'Basic mode' : s.status}</Pill>
              {s.detection.protocol !== 'none' && <Pill tone={s.modelVerified ? 'green' : 'amber'}>{s.modelVerified ? 'Model verified' : 'Generic profile'}</Pill>}
              {s.productId && <Pill>ID {s.productId}</Pill>}
            </div>
          </div>
          <button type="button" aria-label="Refresh" onClick={a.refresh} className="p-2.5 bg-white/5 rounded-full border border-white/10">
            <RefreshCw className="w-4 h-4 text-slate-300" />
          </button>
        </div>
        {s.message && <p className="text-xs text-slate-400 mt-3 leading-relaxed">{s.message}</p>}
        {s.status === 'limited' && s.vendorApps.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-3">
            {s.vendorApps.map((v) => (
              <Btn small key={v.pkg} onClick={() => a.openApp(v.pkg)}>
                <span className="flex items-center gap-1">
                  <ExternalLink className="w-3 h-3" /> Force-stop {v.name}
                </span>
              </Btn>
            ))}
          </div>
        )}
      </Card>

      <Card title="Battery">
        {androidOnly ? (
          <div className="flex gap-3">
            <BatteryTile label="Device" cell={s.androidBattery !== null || s.bleBattery !== null ? { level: s.bleBattery ?? s.androidBattery, charging: false } : null} />
          </div>
        ) : (
          <div className="flex gap-3">
            {s.left && <BatteryTile label="Left" cell={s.left} sub={s.wear.left} />}
            {s.right && <BatteryTile label="Right" cell={s.right} sub={s.wear.right} />}
            <BatteryTile label="Case" cell={s.case} />
          </div>
        )}
        {androidOnly && s.androidBattery === null && s.bleBattery === null && (
          <p className="text-[11px] text-slate-500 mt-3">This device hasn't told Android its battery level yet.</p>
        )}
        {!androidOnly && s.androidBattery !== null && <p className="text-[11px] text-slate-500 mt-3">Android's own reading: {s.androidBattery}%</p>}
      </Card>

      {s.noiseModes.length > 0 && (
        <Card title="Noise control">
          <div className="grid grid-cols-3 gap-2">
            {s.noiseModes.map((m) => {
              const Icon = noiseIcon(m.id);
              return (
                <Btn key={m.id} active={s.noise === m.id} onClick={() => a.setNoise(m.id)} disabled={s.status !== 'connected'}>
                  <span className="flex flex-col items-center gap-1">
                    <Icon className="w-5 h-5" />
                    <span className="text-[11px] leading-tight">{m.label}</span>
                  </span>
                </Btn>
              );
            })}
          </div>
          {s.noise === 'anc-smart' && s.smartLevel && <p className="text-[11px] text-slate-500 mt-3">Smart ANC is using: {s.smartLevel}</p>}
        </Card>
      )}

      {s.detection.protocol === 'oppo' && (
        <Card title="Modes">
          <Toggle
            label="Game mode"
            sub={s.gameSupported ? 'Low latency for games and video' : 'Not confirmed by the buds yet; tap to try'}
            icon={Gamepad2}
            on={!!s.game}
            onChange={a.setGame}
          />
        </Card>
      )}

      {s.eqPresets.length > 0 && (
        <Card title="Sound">
          <div className="grid grid-cols-2 gap-2">
            {s.eqPresets.map((p) => (
              <Btn key={p.id} active={s.eq === p.id} onClick={() => a.setEq(p.id)} disabled={s.status !== 'connected'}>
                {p.label}
              </Btn>
            ))}
          </div>
        </Card>
      )}

      {s.canFind && (
        <Card title="Find my buds">
          <p className="text-[11px] text-amber-300/90 mb-3 flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" /> The buds play a loud chime. Take them out of your ears first.
          </p>
          <Btn active={s.finding} onClick={() => a.find(!s.finding)} disabled={s.status !== 'connected'}>
            <span className="flex items-center gap-2">
              <Radar className="w-4 h-4" /> {s.finding ? 'Stop the chime' : 'Play the chime'}
            </span>
          </Btn>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ demo for the web build

const AIR7 = oppo.OPPO_MODELS.find((m) => m.name === 'realme Buds Air 7')!;

const DEMO: DeviceState = {
  address: '00:00:00:00:00:00',
  name: 'realme Buds Air7 (demo)',
  detection: detect('realme Buds Air7', []),
  status: 'connected',
  message: 'Sample data: Bluetooth works only in the Android app.',
  modelName: AIR7.name,
  modelVerified: true,
  productId: '064812',
  firmware: null,
  androidBattery: null,
  bleBattery: null,
  left: { level: 80, charging: false },
  right: { level: 75, charging: false },
  case: { level: 60, charging: true },
  wear: { left: 'In ear', right: 'In ear' },
  smartLevel: null,
  noiseModes: AIR7.noise.map((n) => ({ id: n.id, label: n.label })),
  noise: 'anc-max',
  gameSupported: true,
  game: false,
  eqPresets: AIR7.eq.map((e) => ({ id: String(e.slot), label: e.label })),
  eq: '0',
  canFind: true,
  finding: false,
  vendorApps: [],
  updatedAt: Date.now(),
};

// ------------------------------------------------------------------ devices screen

const AUDIO_CLASS = 0x0400;
const isAudio = (d: BondedDevice) => d.majorClass === AUDIO_CLASS || detect(d.name, d.uuids).protocol !== 'none';

function DeviceList({ devices, onOpen, onReload, locked }: { devices: BondedDevice[]; onOpen: (d: BondedDevice) => void; onReload: () => void; locked: boolean }) {
  const sorted = [...devices].sort(
    (a, b) => Number(!!b.connected) - Number(!!a.connected) || Number(isAudio(b)) - Number(isAudio(a)) || (a.name || '').localeCompare(b.name || ''),
  );
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-400">Paired devices. Pair new ones in Android's Bluetooth settings first.</p>
        <div className="flex gap-2 shrink-0">
          <Btn small onClick={() => void Bridge.openBluetoothSettings()}>Settings</Btn>
          <Btn small onClick={onReload}>
            <RefreshCw className="w-3 h-3" />
          </Btn>
        </div>
      </div>
      {locked && <p className="text-[11px] text-amber-300">A Lab test is running. Wait for it to finish before opening a device.</p>}
      {sorted.length === 0 && <p className="text-sm text-slate-500">No paired devices found.</p>}
      {sorted.map((d) => {
        const det = detect(d.name, d.uuids);
        const Icon = /bar|speaker|flip|charge|boom|stone|go\s?\d|infini|motion/i.test(d.name || '') ? Speaker : Headphones;
        return (
          <button
            type="button"
            key={d.address}
            disabled={locked}
            onClick={() => onOpen(d)}
            className="w-full flex items-center justify-between p-4 bg-white/5 rounded-2xl border border-white/10 text-left hover:bg-white/10 disabled:opacity-50"
          >
            <span className="flex items-center gap-3">
              <Icon className={`w-6 h-6 ${d.connected ? 'text-[#00FFD1]' : 'text-slate-500'}`} />
              <span>
                <span className="block text-sm font-semibold text-white">{d.alias || d.name || d.address}</span>
                <span className="block text-[11px] text-slate-500">
                  {d.connected ? 'Connected' : 'Not connected'} · {det.protocol === 'none' ? `${det.label}, basic` : `${det.label} controls`}
                  {d.battery >= 0 ? ` · ${d.battery}%` : ''}
                </span>
              </span>
            </span>
            <ChevronRight className="w-4 h-4 text-slate-500" />
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ lab screen

function useLog() {
  const [, setN] = useState(0);
  useEffect(() => onLog(() => setN((n) => n + 1)), []);
  return getLog();
}

function Lab({ devices, releaseDevice, onBusy }: { devices: BondedDevice[]; releaseDevice: () => Promise<void>; onBusy: (b: boolean) => void }) {
  const lines = useLog();
  const [addr, setAddr] = useState(devices.find((d) => d.connected)?.address ?? devices[0]?.address ?? '');
  const dev = devices.find((d) => d.address === addr);
  const [uuids, setUuids] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState<ProbeResult[]>([]);
  const [scan, setScan] = useState<BleScanResult[]>([]);
  const [link, setLink] = useState<RfcommLink | null>(null);
  const [linkUuid, setLinkUuid] = useState('');
  const [raw, setRaw] = useState('');
  const [frame, setFrame] = useState<'raw' | 'oppo' | 'soundcore'>('raw');
  const [cmd, setCmd] = useState('0106');

  useEffect(() => setUuids(dev?.uuids ?? []), [dev]);

  useEffect(() => onBusy(!!busy || !!link), [busy, link, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  // Leaving the Lab closes its console link, so it can't hold the buds' only control channel.
  useEffect(() => () => void link?.close(), [link]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await releaseDevice();
      if (link && label !== 'open') {
        await link.close();
        setLink(null);
      }
      await fn();
    } catch (e) {
      log('err', 'lab', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  };

  const send = async () => {
    if (!link) return;
    try {
      const body = fromHex(raw);
      let bytes = body;
      if (frame === 'oppo') bytes = oppo.encode(parseInt(cmd, 16), 0x10, body);
      if (frame === 'soundcore') {
        const c = fromHex(cmd.padStart(4, '0'));
        bytes = sc.encode(c[0], c[1], body);
      }
      await link.write(bytes);
    } catch (e) {
      log('err', 'lab', e instanceof Error ? e.message : String(e));
    }
  };

  const services = [...new Set([...uuids.map((u) => u.toLowerCase()), oppo.OPPO_UUID, '00001101-0000-1000-8000-00805f9b34fb'])];

  return (
    <div className="space-y-5">
      <Card title="Protocol lab">
        <p className="text-[11px] text-slate-400 leading-relaxed mb-3">
          For devices with no known protocol (JBL, boAt, soundbars). Each test only asks the device questions and logs the answers. Copy the log and
          share it so support for your device can be added. Running a test pauses the Controls screen's link.
        </p>
        <label className="block text-[11px] text-slate-500 mb-1" htmlFor="lab-dev">
          Device
        </label>
        <select id="lab-dev" value={addr} onChange={(e) => setAddr(e.target.value)} className="w-full bg-black/40 border border-white/10 rounded-xl p-2 text-sm">
          {devices.map((d) => (
            <option key={d.address} value={d.address}>
              {(d.alias || d.name || d.address) + (d.connected ? ' (connected)' : '')}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-2 mt-3">
          <Btn small disabled={!!busy || !dev} onClick={() => run('sdp', async () => setUuids(await refreshUuids(dev!.address, dev!.uuids)))}>
            Read services
          </Btn>
          <Btn
            small
            disabled={!!busy || !dev}
            onClick={() =>
              run('probe', async () => {
                setResults([]);
                const u = await refreshUuids(dev!.address, dev!.uuids);
                setUuids(u);
                await probeRfcomm(dev!, u, (r) => setResults((x) => [...x, r]));
              })
            }
          >
            Auto-probe links
          </Btn>
          <Btn
            small
            disabled={!!busy || !dev}
            onClick={() =>
              run('ch', async () => {
                setResults([]);
                await probeChannels(dev!, 1, 30, (r) => setResults((x) => [...x, r]));
              })
            }
          >
            Try channels 1–30
          </Btn>
          <Btn
            small
            disabled={!!busy || !dev}
            onClick={() =>
              run('gatt', async () => {
                ensureGattLog();
                await dumpGatt(dev!.address);
              })
            }
          >
            BLE services
          </Btn>
          <Btn
            small
            disabled={!!busy}
            onClick={() =>
              run('scan', async () => {
                setScan([]);
                const h = await Bridge.addListener('bleScanResult', (r) => setScan((x) => (x.some((y) => y.address === r.address) ? x : [...x, r])));
                await Bridge.bleScan({ durationMs: 8000 });
                await new Promise((r) => setTimeout(r, 8200));
                await h.remove();
              })
            }
          >
            BLE scan
          </Btn>
        </div>
        {busy && <p className="text-[11px] text-[#00FFD1] mt-2">Working…</p>}
        <p className="text-[10px] text-slate-500 mt-2">"Try channels" opens raw channels with no service record and can briefly drop call audio.</p>
      </Card>

      {uuids.length > 0 && (
        <Card title="Services (SDP)">
          <ul className="space-y-1">
            {uuids.map((u) => (
              <li key={u} className="text-[11px] font-mono text-slate-300 flex justify-between gap-2">
                <span className="break-all">{u}</span>
                <span className="text-slate-500 shrink-0">{uuidLabel(u)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {results.length > 0 && (
        <Card title="Probe results">
          <ul className="space-y-2">
            {results.map((r, i) => (
              <li key={i} className="text-[11px]">
                <span className={r.opened ? 'text-emerald-300' : 'text-slate-500'}>{r.opened ? '● ' : '○ '}</span>
                <span className="text-slate-200">{r.target}</span>
                <span className="block text-slate-500 ml-4 break-all">{r.note}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {scan.length > 0 && (
        <Card title="BLE scan">
          <ul className="space-y-1">
            {[...scan]
              .sort((a, b) => b.rssi - a.rssi)
              .map((r) => (
                <li key={r.address} className="text-[11px] text-slate-300">
                  {r.name || '(no name)'}{' '}
                  <span className="text-slate-500">
                    {r.address} {r.rssi} dBm {Object.keys(r.manufacturer).map((k) => `mfr ${k}`).join(' ')}
                  </span>
                </li>
              ))}
          </ul>
        </Card>
      )}

      <Card title="Console">
        <div className="flex gap-2">
          <select aria-label="Service" value={linkUuid} onChange={(e) => setLinkUuid(e.target.value)} className="flex-1 bg-black/40 border border-white/10 rounded-xl p-2 text-xs">
            <option value="">Pick a service…</option>
            {services.map((u) => (
              <option key={u} value={u}>{`${uuidLabel(u)} ${u.slice(0, 8)}`}</option>
            ))}
          </select>
          {link ? (
            <Btn
              small
              onClick={() => {
                void link.close();
                setLink(null);
              }}
            >
              Close
            </Btn>
          ) : (
            <Btn
              small
              disabled={!linkUuid || !dev || !!busy}
              onClick={() =>
                run('open', async () => {
                  const l = await RfcommLink.open(dev!.address, [{ uuid: linkUuid, secure: true }, { uuid: linkUuid, secure: false }], 'console');
                  l.onClose(() => setLink(null));
                  setLink(l);
                })
              }
            >
              Open
            </Btn>
          )}
        </div>
        <div className="flex gap-2 mt-2">
          {(['raw', 'oppo', 'soundcore'] as const).map((f) => (
            <Btn small key={f} active={frame === f} onClick={() => setFrame(f)}>
              {f === 'raw' ? 'Raw bytes' : f === 'oppo' ? 'realme frame' : 'Soundcore frame'}
            </Btn>
          ))}
        </div>
        <div className="flex gap-2 mt-2">
          {frame !== 'raw' && (
            <input aria-label="Command" value={cmd} onChange={(e) => setCmd(e.target.value)} className="w-20 bg-black/40 border border-white/10 rounded-xl p-2 text-xs font-mono" placeholder="cmd" />
          )}
          <input
            aria-label="Bytes"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-xl p-2 text-xs font-mono"
            placeholder={frame === 'raw' ? 'hex, e.g. aa 07 00 00 06 01 f0 00 00' : 'payload hex (may be empty)'}
          />
          <Btn small disabled={!link} onClick={() => void send()}>
            <Send className="w-3 h-3" />
          </Btn>
        </div>
        <p className="text-[10px] text-slate-500 mt-2">
          {frame === 'oppo' ? 'realme frame: command like 0106 (battery), 010C (noise mode), 0105 (firmware). ' : ''}
          {frame === 'soundcore' ? 'Soundcore frame: command like 0101 (state), 0103 (battery). ' : ''}
          Bytes you type are sent as they are. Stick to queries you understand; Budslink has no firmware-update commands.
        </p>
      </Card>

      <Card
        title={`Log (${lines.length})`}
        right={
          <div className="flex gap-2">
            <Btn small onClick={() => void navigator.clipboard?.writeText(logText())}>
              <span className="flex items-center gap-1">
                <Copy className="w-3 h-3" /> Copy
              </span>
            </Btn>
            <Btn small onClick={clearLog}>
              <Trash2 className="w-3 h-3" />
            </Btn>
          </div>
        }
      >
        <pre className="text-[10px] leading-snug font-mono text-slate-300 max-h-80 overflow-auto whitespace-pre-wrap break-all">
          {lines
            .slice(-300)
            .map((l) => `${new Date(l.t).toTimeString().slice(0, 8)} ${l.dir} [${l.src}] ${l.text}`)
            .join('\n') || 'Nothing yet.'}
        </pre>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ app

type Tab = 'devices' | 'device' | 'lab';

export default function App() {
  const native = useMemo(isNative, []);
  const [tab, setTab] = useState<Tab>(native ? 'devices' : 'device');
  const [ready, setReady] = useState<'checking' | 'ok' | 'no-permission' | 'off' | 'none'>(native ? 'checking' : 'ok');
  const [devices, setDevices] = useState<BondedDevice[]>([]);
  const [ctrl, setCtrl] = useState<DeviceController | null>(null);
  const [state, setState] = useState<DeviceState | null>(native ? null : DEMO);
  const [labBusy, setLabBusy] = useState(false);

  const check = useCallback(async () => {
    try {
      const s = await Bridge.status();
      if (!s.available) return setReady('none');
      if (!s.permission) return setReady('no-permission');
      if (!s.enabled) return setReady('off');
      setReady('ok');
      const r = await Bridge.bonded();
      setDevices(r.devices);
    } catch (e) {
      log('err', 'app', e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (!native) return;
    void check();
    const hs = [Bridge.addListener('adapter', () => void check()), Bridge.addListener('acl', () => void check())];
    return () => hs.forEach((h) => void h.then((x) => x.remove()));
  }, [native, check]);

  useEffect(() => (ctrl ? ctrl.subscribe(setState) : undefined), [ctrl]);

  const release = useCallback(async () => {
    if (ctrl) {
      await ctrl.dispose();
      setCtrl(null);
      setState((s) => s && { ...s, status: 'closed', message: 'Paused for the Lab. Open the device again from Devices.' });
    }
  }, [ctrl]);

  const open = async (d: BondedDevice) => {
    if (labBusy) return;
    await release();
    const c = new DeviceController(d);
    setCtrl(c);
    setTab('device');
    void c.connect();
  };

  const guard = (p: Promise<void>) => void p.catch((e) => log('err', 'ui', e instanceof Error ? e.message : String(e)));
  const actions: Actions =
    native && ctrl
      ? {
          setNoise: (id) => guard(ctrl.setNoise(id)),
          setGame: (on) => guard(ctrl.setGame(on)),
          setEq: (id) => guard(ctrl.setEq(id)),
          find: (on) => guard(ctrl.find(on)),
          refresh: () => guard(ctrl.refresh()),
          openApp: (pkg) => guard(Bridge.openAppInfo({ package: pkg }).then(() => undefined)),
        }
      : {
          setNoise: (id) => setState((s) => s && { ...s, noise: id }),
          setGame: (on) => setState((s) => s && { ...s, game: on }),
          setEq: (id) => setState((s) => s && { ...s, eq: id }),
          find: (on) => setState((s) => s && { ...s, finding: on }),
          refresh: () => undefined,
          openApp: () => undefined,
        };

  return (
    <div className="min-h-screen bg-[#05070A] text-slate-100 font-sans relative overflow-x-hidden">
      <div className="fixed inset-0 bg-[radial-gradient(circle_at_50%_30%,_#0F2027_0%,_#05070A_70%)] pointer-events-none z-0" />
      <div className="max-w-xl mx-auto min-h-screen flex flex-col relative z-10 px-5 pb-28">
        <header className="pt-8 pb-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {tab === 'device' && native && (
              <button type="button" aria-label="Back to devices" onClick={() => setTab('devices')} className="p-2 bg-white/5 rounded-full border border-white/10">
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">
                BUDS<span className="text-[#00FFD1]">LINK</span>
              </h1>
              <p className="text-[10px] uppercase tracking-[0.2em] text-slate-500 font-bold">Universal audio controller</p>
            </div>
          </div>
          {ready === 'ok' ? <Bluetooth className="w-5 h-5 text-[#00FFD1]" /> : <BluetoothOff className="w-5 h-5 text-slate-500" />}
        </header>

        <main className="flex-1 space-y-4">
          {native && ready === 'no-permission' && (
            <Card title="Bluetooth permission">
              <p className="text-sm text-slate-300 mb-4">
                Budslink needs the Nearby devices permission to talk to your buds and speakers. On Android 12 and newer it does not ask for location.
              </p>
              <Btn
                active
                onClick={async () => {
                  await Bridge.requestBluetooth();
                  void check();
                }}
              >
                Allow Bluetooth
              </Btn>
            </Card>
          )}
          {native && ready === 'off' && (
            <Card title="Bluetooth is off">
              <Btn active onClick={() => void Bridge.openBluetoothSettings()}>
                Open Bluetooth settings
              </Btn>
            </Card>
          )}
          {native && ready === 'none' && <Card title="No Bluetooth">This phone has no Bluetooth adapter.</Card>}
          {!native && <p className="text-[11px] text-amber-300">This is the web preview with sample data. Install the Android app for real Bluetooth.</p>}

          {ready === 'ok' && tab === 'devices' && <DeviceList devices={devices} onOpen={(d) => void open(d)} onReload={() => void check()} locked={labBusy} />}
          {ready === 'ok' && tab === 'device' && state && <DevicePanel s={state} a={actions} />}
          {ready === 'ok' && tab === 'device' && !state && <p className="text-sm text-slate-500">Pick a device on the Devices tab.</p>}
          {ready === 'ok' && tab === 'lab' && (native ? <Lab devices={devices} releaseDevice={release} onBusy={setLabBusy} /> : <p className="text-sm text-slate-500">The lab needs the Android app.</p>)}
        </main>
      </div>

      <nav className="fixed bottom-0 inset-x-0 z-20 bg-[#05070A]/90 backdrop-blur-xl border-t border-white/10">
        <div className="max-w-xl mx-auto flex justify-around py-3">
          {(
            [
              ['devices', 'Devices', Bluetooth],
              ['device', 'Controls', Sliders],
              ['lab', 'Lab', FlaskConical],
            ] as [Tab, string, any][]
          ).map(([t, label, Icon]) => (
            <button
              type="button"
              key={t}
              onClick={() => setTab(t)}
              aria-current={tab === t ? 'page' : undefined}
              className={`flex flex-col items-center gap-1 text-[10px] font-bold uppercase tracking-wider ${tab === t ? 'text-[#00FFD1]' : 'text-slate-500'}`}
            >
              <Icon className="w-5 h-5" />
              {label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
