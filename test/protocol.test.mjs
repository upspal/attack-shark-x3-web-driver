// Round-trips every packet the vendor app was captured sending (from
// github.com/prodmutant/Attack-Shark-X3/captures) through parse -> build and
// requires identical bytes. Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as P from '../protocol.js';

const corpus = JSON.parse(readFileSync(new URL('./captured-packets.json', import.meta.url)))
  .map((hex) => Uint8Array.from(hex.trim().split(/\s+/), (x) => parseInt(x, 16)));

const byId = (id) => corpus.filter((p) => p[0] === id);
const hex = P.toHex;

test('corpus has every config report type', () => {
  for (const id of [0x04, 0x05, 0x06, 0x08, 0x0c]) assert.ok(byId(id).length > 0, `no 0x${id.toString(16)} packets`);
});

test('every captured checksum verifies', () => {
  for (const p of [...byId(0x04), ...byId(0x05), ...byId(0x08)]) assert.ok(P.verifyCheck(p), hex(p));
});

test('sensor (0x04) round-trips', () => {
  for (const p of byId(0x04)) assert.equal(hex(P.buildSensor(P.parseSensor(p))), hex(p));
});

test('power (0x05) round-trips', () => {
  for (const p of byId(0x05)) assert.equal(hex(P.buildPower(P.parsePower(p))), hex(p));
});

test('polling (0x06) round-trips', () => {
  for (const p of byId(0x06)) assert.equal(hex(P.buildPolling(P.parsePolling(p).pollingHz)), hex(p));
});

test('buttons (0x08) round-trips', () => {
  for (const p of byId(0x08)) assert.equal(hex(P.buildButtons(P.parseButtons(p))), hex(p));
});

test('commit (0x0c) matches capture', () => {
  for (const p of byId(0x0c)) assert.equal(hex(P.buildCommit()), hex(p));
});

test('factory config builds and encodes 26000 DPI as raw 519', () => {
  const s = P.buildSensor(P.factoryConfig());
  assert.equal(s[8 + 5], 0x07);
  assert.equal(s[16 + 5], 0x02);
  assert.equal(s[5], 0x3f);
  assert.equal(P.buildApplyBurst(P.factoryConfig()).length, 5);
});

test('builders reject out-of-range values', () => {
  const c = P.factoryConfig();
  assert.throws(() => P.buildPolling(2000));
  assert.throws(() => P.buildSensor({ ...c, dpi: [26050, ...c.dpi.slice(1)] }));
  assert.throws(() => P.buildSensor({ ...c, activeStage: 6 }));
  assert.throws(() => P.buildPower({ ...c, deepSleepMin: 61 }));
});

test('status frames decode', () => {
  assert.deepEqual(P.parseStatus([0x03, 0x00, 0x10, 0x03, 0x00]), { type: 'dpi-stage', activeStage: 2 });
  const b = P.parseStatus([0x03, 0x10, 0x40, 0x01, 0x09]);
  assert.equal(b.type, 'battery');
  assert.equal(b.volts, 4);
  assert.equal(b.percent, 70);
  assert.equal(P.parseStatus([0x03, 0x10, 0x50, 0x00, 0x0c]).onBattery, false);
  assert.equal(P.parseStatus([0x03, 0x10, 0x03, 0x00, 0xff]).type, 'battery-placeholder');
});

test('shortcut description matches vendor entries', () => {
  assert.equal(P.describeSlot([0x11, 0x01, 0x1b]), 'Ctrl + X');
  assert.equal(P.describeSlot([0x11, 0x0a, 0x16]), 'Shift + Win + S');
});
