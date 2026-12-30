// Run with: npm test   (node:test through tsx)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from './hex';
import * as oppo from './oppo';
import * as sc from './soundcore';
import { detect } from './detect';

const decodeAll = (hex: string) => new oppo.Reassembler().push(fromHex(hex)).map(oppo.decode);

test('oppo frame layout matches published captures', () => {
  // Battery request as captured from the vendor apps: AA 07 00 00 06 01 F0 00 00
  assert.equal(toHex(oppo.req.battery()), 'aa0700000601f00000');
  // ANC set slot 3 → payload 01 01 08
  const f = oppo.req.ancSet(3);
  assert.deepEqual([...f.slice(4, 6)], [0x04, 0x04]);
  assert.deepEqual([...f.slice(7)], [0x03, 0x00, 0x01, 0x01, 0x08]);
  assert.equal(f[1], f.length - 2);
});

test('oppo battery reply (Gadgetbridge test vector)', () => {
  const ev = decodeAll('AA0F000006810208000003016402640346');
  assert.deepEqual(ev[0], {
    kind: 'battery',
    cells: [
      { part: 1, level: 100, charging: false },
      { part: 2, level: 100, charging: false },
      { part: 3, level: 70, charging: false },
    ],
  });
});

test('oppo two frames in one chunk, split across chunks', () => {
  const hex = 'AA4100000881013A00000E010100000101010101010205010103000101040C0101050001010600020100000201010102010206020103000201040B0201050002010600AA0F000006810208000003016402640346';
  const r = new oppo.Reassembler();
  const b = fromHex(hex);
  const a = r.push(b.slice(0, 30));
  const c = r.push(b.slice(30));
  assert.equal(a.length + c.length, 2);
  assert.equal(c[c.length - 1].cmd, 0x8106);
});

test('oppo firmware strings', () => {
  const o = decodeAll('aa4f00000581f34800000a312c312c312c312c322c3136302c312c332c3838382c312c342c302c322c312c312c322c322c3136302c322c332c3838382c322c342c302c332c312c312c332c322c38323700')[0];
  assert.deepEqual(o, { kind: 'firmware', version: '160.160.827' });
  const realme = decodeAll('aa2a040005810e23000003312c322c312e312e302e37352c322c322c312e312e302e37352c332c322c303031')[0];
  assert.deepEqual(realme, { kind: 'firmware', version: '1.1.0.75' });
});

test('oppo noise mask and push', () => {
  const model = oppo.findOppoModel('realme Buds Air7', '064812');
  assert.equal(model.name, 'realme Buds Air 7');
  // push 0x0204, topic 3 (noise), what=1 arg=1 mask=0x08 → ANC Max
  const msg = oppo.encode(0x0204, 1, [3, 1, 1, 0x08]);
  const ev = decodeAll(toHex(msg))[0];
  assert.deepEqual(ev, { kind: 'anc', mask: 8 });
  assert.equal(oppo.modeFromMask(model, 8)?.id, 'anc-max');
  assert.equal(oppo.modeFromMask(model, 2)?.id, 'transparency');
  assert.equal(oppo.findOppoModel('OnePlus Buds 3').noise.length, 3);
});

test('oppo charging flag and missing bud', () => {
  const msg = oppo.encode(0x8106, 5, [0, 3, 1, 0x80 | 55, 2, 0xff, 3, 90]);
  const ev = decodeAll(toHex(msg))[0];
  assert.ok(ev && ev.kind === 'battery');
  if (ev && ev.kind === 'battery') {
    assert.deepEqual(ev.cells[0], { part: 1, level: 55, charging: true });
    assert.equal(ev.cells[1].level, null);
  }
});

test('soundcore framing and checksum', () => {
  // request state: 08 EE 00 00 00 01 01 0A 00 + checksum
  assert.equal(toHex(sc.scReq.state()), '08ee00000001010a0002');
  const reply = Uint8Array.from([0x09, 0xff, 0x00, 0x00, 0x01, 0x01, 0x03, 0x0c, 0x00, 0x04, 0x03, 0x00]);
  let sum = 0;
  for (let i = 0; i < reply.length - 1; i++) sum = (sum + reply[i]) & 0xff;
  reply[reply.length - 1] = sum;
  const msgs = new sc.ScReassembler().push(reply);
  assert.equal(msgs.length, 1);
  assert.deepEqual(sc.scDecode(msgs[0]), { kind: 'battery', left: 80, right: 60, single: null });
});

test('brand detection', () => {
  assert.equal(detect('realme Buds Air7', []).protocol, 'oppo');
  assert.equal(detect('OnePlus Buds Pro 3', []).label, 'OnePlus');
  assert.equal(detect('Some speaker', ['0cf12d31-fac3-4553-bd80-d6832e7b3952']).protocol, 'soundcore');
  assert.equal(detect('soundcore Liberty 4 NC', []).brand, 'soundcore');
  assert.equal(detect('JBL Tune 520BT', []).brand, 'jbl');
  assert.equal(detect('boAt Airdopes 141', []).brand, 'boat');
  assert.equal(detect('Speaker X', ['0000079a-d102-11e1-9b23-00025b00a5a5']).protocol, 'oppo');
});
