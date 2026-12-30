/** Guesses which brand protocol a device speaks, from its name and the services it advertises. */

import { OPPO_UUID, OPPO_UUID_ALT } from './oppo';
import { SOUNDCORE_UUID_PREFIX } from './soundcore';

export type Brand = 'oppo' | 'soundcore' | 'jbl' | 'boat' | 'generic';

export interface Detection {
  brand: Brand;
  label: string; // shown to the user, e.g. "realme"
  protocol: 'oppo' | 'soundcore' | 'none';
  reason: string;
}

const has = (uuids: string[], u: string) => uuids.some((x) => x.toLowerCase() === u);

export function detect(name: string, uuids: string[]): Detection {
  const n = (name || '').toLowerCase();
  const lu = uuids.map((u) => u.toLowerCase());
  const oppoUuid = has(lu, OPPO_UUID) || has(lu, OPPO_UUID_ALT);
  const scUuid = lu.some((u) => u.startsWith(SOUNDCORE_UUID_PREFIX));

  const vendorLabel = /oneplus|nord buds/.test(n) ? 'OnePlus' : /oppo|enco/.test(n) ? 'OPPO' : /dizo/.test(n) ? 'DIZO' : 'realme';
  if (oppoUuid) return { brand: 'oppo', label: vendorLabel, protocol: 'oppo', reason: 'advertises the realme/OnePlus/OPPO control service' };
  if (/realme|oppo|oneplus|enco|dizo|nord buds|techlife/.test(n))
    return { brand: 'oppo', label: vendorLabel, protocol: 'oppo', reason: 'name matches realme/OnePlus/OPPO' };

  if (scUuid) return { brand: 'soundcore', label: 'Soundcore (Anker)', protocol: 'soundcore', reason: 'advertises the Soundcore control service' };
  if (/soundcore|anker|liberty|life\s?q|life\s?p|life\s?a|space\s?(one|q|a)|motion|boom|infini|r50i|p20i|p40i|a20i|a30i|aerofit|sleep a/.test(n))
    return { brand: 'soundcore', label: 'Soundcore (Anker)', protocol: 'soundcore', reason: 'name matches Soundcore' };

  if (/jbl|harman/.test(n)) return { brand: 'jbl', label: 'JBL', protocol: 'none', reason: 'name matches JBL' };
  if (/boat|airdopes|rockerz|nirvana|immortal|aavante|stone \d/.test(n)) return { brand: 'boat', label: 'boAt', protocol: 'none', reason: 'name matches boAt' };

  return { brand: 'generic', label: 'Bluetooth device', protocol: 'none', reason: 'no brand protocol known' };
}

/** Vendor apps that may hold the control link; Budslink offers to open their App info page. */
export const VENDOR_APPS: Record<Brand, { pkg: string; name: string }[]> = {
  oppo: [
    { pkg: 'com.realme.link', name: 'realme Link' },
    { pkg: 'com.heytap.headset', name: 'HeyMelody' },
    { pkg: 'com.oneplus.twspods', name: 'OnePlus Buds' },
  ],
  soundcore: [{ pkg: 'com.oceanwing.soundcore', name: 'Soundcore' }],
  jbl: [],
  boat: [],
  generic: [],
};
