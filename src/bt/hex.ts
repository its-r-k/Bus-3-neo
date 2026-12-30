/** Small byte helpers shared by every protocol module. */

export function toHex(bytes: ArrayLike<number>, sep = ''): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i++) out.push((bytes[i] & 0xff).toString(16).padStart(2, '0'));
  return out.join(sep);
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length % 2 !== 0) throw new Error('Hex needs an even number of digits');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

export function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Little-endian unsigned integer of up to 4 bytes. */
export function leUint(b: Uint8Array, off: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len && off + i < b.length; i++) v |= (b[off + i] & 0xff) << (8 * i);
  return v >>> 0;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
