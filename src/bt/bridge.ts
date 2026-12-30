/** Typed access to the native BudsBridge plugin (android only; the web build uses demo mode). */

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface BondedDevice {
  address: string;
  name: string;
  alias?: string;
  type: 'classic' | 'le' | 'dual' | 'unknown';
  bondState: number;
  majorClass?: number;
  deviceClass?: number;
  uuids: string[];
  connected?: boolean;
  battery: number; // -1 when Android does not know
}

export interface RfcommAttempt {
  uuid?: string;
  channel?: number;
  secure?: boolean;
}

export interface GattService {
  uuid: string;
  characteristics: { uuid: string; properties: number }[];
}

export interface BleScanResult {
  address: string;
  name: string;
  rssi: number;
  serviceUuids: string[];
  manufacturer: Record<string, string>;
}

interface BudsBridgePlugin {
  status(): Promise<{ available: boolean; enabled: boolean; permission: boolean; sdk: number; manufacturer: string; model: string }>;
  requestBluetooth(): Promise<{ granted: boolean }>;
  openBluetoothSettings(): Promise<void>;
  openAppInfo(o: { package: string }): Promise<{ installed: boolean }>;
  installedApps(o: { packages: string[] }): Promise<Record<string, boolean>>;
  bonded(): Promise<{ devices: BondedDevice[] }>;
  device(o: { address: string }): Promise<BondedDevice>;
  fetchUuids(o: { address: string }): Promise<{ started: boolean }>;
  rfcommOpen(o: { address: string; attempts: RfcommAttempt[] }): Promise<{ id: number; attempt: number }>;
  rfcommWrite(o: { id: number; hex: string }): Promise<void>;
  rfcommClose(o: { id: number }): Promise<void>;
  bleScan(o: { durationMs: number }): Promise<void>;
  bleStopScan(): Promise<void>;
  gattConnect(o: { address: string }): Promise<{ id: number; services: GattService[] }>;
  gattRead(o: { id: number; service: string; characteristic: string }): Promise<{ hex: string }>;
  gattWrite(o: { id: number; service: string; characteristic: string; hex: string; noResponse?: boolean }): Promise<void>;
  gattNotify(o: { id: number; service: string; characteristic: string; enable: boolean }): Promise<void>;
  gattClose(o: { id: number }): Promise<void>;
  addListener(event: 'rfcommData', fn: (e: { id: number; hex: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'rfcommClosed', fn: (e: { id: number; address: string; reason: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'uuids', fn: (e: { address: string; uuids: string[] }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'acl', fn: (e: { address: string; connected: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'battery', fn: (e: { address: string; level: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'adapter', fn: (e: { enabled: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'bleScanResult', fn: (e: BleScanResult) => void): Promise<PluginListenerHandle>;
  addListener(event: 'bleScanDone' | 'bleScanFailed', fn: (e: unknown) => void): Promise<PluginListenerHandle>;
  addListener(event: 'gattNotify', fn: (e: { id: number; service: string; characteristic: string; hex: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'gattState', fn: (e: { id: number; address: string; connected: boolean; status: number }) => void): Promise<PluginListenerHandle>;
}

export const Bridge = registerPlugin<BudsBridgePlugin>('BudsBridge');

export const isNative = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

/** Standard 16-bit Bluetooth UUIDs, written in full. */
export const std = (short: string) => `0000${short.toLowerCase()}-0000-1000-8000-00805f9b34fb`;

export const KNOWN_UUIDS: Record<string, string> = {
  [std('1101')]: 'Serial Port (SPP)',
  [std('1108')]: 'Headset',
  [std('110b')]: 'Audio Sink (A2DP)',
  [std('110c')]: 'Remote Control Target',
  [std('110e')]: 'Remote Control (AVRCP)',
  [std('111e')]: 'Hands-Free (HFP)',
  [std('1200')]: 'Device ID (PnP)',
  [std('180f')]: 'Battery Service',
  [std('180a')]: 'Device Information',
  [std('184e')]: 'LE Audio (ASCS)',
  [std('fe2c')]: 'Google Fast Pair',
  '0000079a-d102-11e1-9b23-00025b00a5a5': 'realme / OnePlus / OPPO control',
  '00001107-d102-11e1-9b23-00025b00a5a5': 'realme / OnePlus / OPPO control (alt)',
  '66666666-6666-6666-6666-666666666666': 'OnePlus extra',
};

export function uuidLabel(u: string): string {
  const k = u.toLowerCase();
  if (KNOWN_UUIDS[k]) return KNOWN_UUIDS[k];
  if (k.startsWith('0cf12d31-fac3-4553-bd80-d6832e7b')) return `Soundcore control (model ${k.slice(-4).toUpperCase()})`;
  if (k.endsWith('-0000-1000-8000-00805f9b34fb')) return `Standard ${k.slice(4, 8).toUpperCase()}`;
  return 'Vendor-specific';
}

/** BLE services used for firmware updates. Budslink never writes to these. */
export const OTA_SERVICES = [
  std('fe59'), // Nordic secure DFU
  '00001530-1212-efde-1523-785feabcd123', // Nordic legacy DFU
  '1d14d6ee-fd63-4fa1-bfa4-8f47b42119f0', // Silicon Labs OTA
  std('fef5'), // Dialog SUOTA
  std('fe2c'), // Fast Pair (account keys)
];

export const isOtaService = (u: string) => OTA_SERVICES.includes(u.toLowerCase());
