// Attack Shark X3 configuration protocol.
//
// Pure functions only: no DOM, no WebHID. Every builder returns the full
// report *including* the report ID in byte 0, exactly as the vendor tool hands
// it to HidD_SetFeature. The WebHID transport strips byte 0 before sending.
//
// Wire format credit: reverse-engineered by the community, chiefly
// github.com/prodmutant/Attack-Shark-X3 (docs/PROTOCOL.md, MIT). The builders
// here are checked byte-for-byte against that project's captured packets by
// test/protocol.test.mjs.

export const VENDOR_ID = 0x1d57;
export const PRODUCT_ID_WIRELESS = 0xfa60; // 2.4 GHz receiver
export const PRODUCT_ID_WIRED = 0xfa61;    // USB cable
export const PRODUCT_IDS = [PRODUCT_ID_WIRELESS, PRODUCT_ID_WIRED];

export const CONFIG_USAGE_PAGE = 0x000b; // feature reports, write-only
export const STATUS_USAGE_PAGE = 0x000a; // input reports: battery, DPI button

export const REPORT = { SENSOR: 0x04, POWER: 0x05, POLLING: 0x06, BUTTONS: 0x08, COMMIT: 0x0c };
const LENGTH = { 0x04: 56, 0x05: 15, 0x06: 9, 0x08: 59, 0x0c: 10 };
const CHECK_AT = { 0x04: 50, 0x05: 11, 0x08: 57 };
const PROFILE = 0x01;

export const POLLING_RATES = { 1000: 0x01, 500: 0x02, 250: 0x04, 125: 0x08 };
export const DPI_STEP = 50;
export const DPI_MIN = 50;
export const DPI_MAX = 26000;
export const DPI_SLOTS = 8;
export const BUTTON_SLOTS = 18;

// Physical button -> slot in the 18-slot table. Other slots are not wired on the X3.
export const BUTTONS = [
  { name: 'Left', slot: 0 },
  { name: 'Right', slot: 1 },
  { name: 'Middle (wheel click)', slot: 2 },
  { name: 'Forward (front side)', slot: 6 },
  { name: 'Back (rear side)', slot: 7 },
];

export const ACTION_SHORTCUT = 0x11;

// Action codes confirmed by reassigning a button in the vendor tool.
export const ACTIONS = [
  { code: 0x02, label: 'Left click', group: 'Mouse' },
  { code: 0x03, label: 'Right click', group: 'Mouse' },
  { code: 0x04, label: 'Middle click', group: 'Mouse' },
  { code: 0x05, label: 'Back', group: 'Mouse' },
  { code: 0x06, label: 'Forward', group: 'Mouse' },
  { code: 0x07, label: 'Double click', group: 'Mouse' },
  { code: 0x08, label: 'Fire button (rapid click)', group: 'Mouse' },
  { code: 0x09, label: 'Scroll up', group: 'Mouse' },
  { code: 0x0a, label: 'Scroll down', group: 'Mouse' },
  { code: 0x0d, label: 'DPI cycle', group: 'DPI' },
  { code: 0x0e, label: 'DPI +', group: 'DPI' },
  { code: 0x0f, label: 'DPI −', group: 'DPI' },
  { code: 0x10, label: 'Easy aim (sniper)', group: 'DPI' },
  { code: 0x15, label: 'Media player', group: 'Media' },
  { code: 0x17, label: 'Next track', group: 'Media' },
  { code: 0x18, label: 'Play / pause', group: 'Media' },
  { code: 0x1a, label: 'Mute', group: 'Media' },
  { code: 0x1b, label: 'Volume +', group: 'Media' },
  { code: 0x23, label: 'My computer', group: 'System' },
  { code: 0x25, label: 'Browser home', group: 'System' },
  { code: 0x01, label: 'Disabled', group: 'Other' },
  { code: ACTION_SHORTCUT, label: 'Keyboard shortcut…', group: 'Other' },
];

export const FACTORY = Object.freeze({
  dpi: [800, 1600, 2400, 3200, 6400, 26000, 50, 50],
  stageCount: 6,
  activeStage: 1, // zero-based
  colors: ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ff4000', '#ffffff'],
  liftOffMm: 2,
  ripple: false,
  angleSnap: false,
  motionSync: false,
  pollingHz: 1000,
  sleepMin: 0.5,
  deepSleepMin: 10,
  keyResponseMs: 4,
  buttons: [
    [0x02, 0, 0], [0x03, 0, 0], [0x04, 0, 0], [0x0d, 0, 0], [0x3c, 0, 0], [0x0f, 0, 0],
    [0x06, 0, 0], [0x05, 0, 0], [0x3c, 0, 0], [0x01, 0, 0], [0x01, 0, 0], [0x01, 0, 0],
    [0x01, 0, 0], [0x01, 0, 0], [0x01, 0, 0], [0x01, 0, 0], [0x0a, 0, 0], [0x09, 0, 0],
  ],
});

export function factoryConfig() {
  return structuredClone({ ...FACTORY, buttons: FACTORY.buttons.map((b) => [...b]) });
}

// ------------------------------------------------------------- primitives --

function blank(id) {
  const b = new Uint8Array(LENGTH[id]);
  b[0] = id;
  b[1] = LENGTH[id];
  b[2] = PROFILE;
  return b;
}

function applyCheck(b, id) {
  const at = CHECK_AT[id];
  let sum = 0;
  for (let i = 3; i < at; i++) sum += b[i];
  b[at] = (sum >> 8) & 0xff;
  b[at + 1] = sum & 0xff;
  return b;
}

export function verifyCheck(b) {
  const at = CHECK_AT[b[0]];
  if (at === undefined) return true;
  let sum = 0;
  for (let i = 3; i < at; i++) sum += b[i];
  return ((b[at] << 8) | b[at + 1]) === (sum & 0xffff);
}

export function snapDpi(dpi) {
  const n = Math.round(Number(dpi) / DPI_STEP) * DPI_STEP;
  return Math.min(DPI_MAX, Math.max(DPI_MIN, Number.isFinite(n) ? n : DPI_MIN));
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [0, 0, 0];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// --------------------------------------------------------------- builders --

export function buildCommit() {
  const b = blank(REPORT.COMMIT);
  b.set([0x01, 0xfe, 0x01, 0xfe], 2);
  return b;
}

export function buildPolling(hz) {
  const code = POLLING_RATES[hz];
  if (code === undefined) throw new RangeError(`Polling rate must be one of 125/250/500/1000, got ${hz}`);
  const b = blank(REPORT.POLLING);
  b[3] = code;
  b[4] = 0xff - code;
  return b;
}

export function buildSensor(cfg) {
  const count = cfg.stageCount;
  if (!(count >= 1 && count <= DPI_SLOTS)) throw new RangeError('Stage count must be 1–8');
  if (!(cfg.activeStage >= 0 && cfg.activeStage < count)) throw new RangeError('Active stage is not an enabled stage');

  const b = blank(REPORT.SENSOR);
  b[3] = cfg.liftOffMm === 1 ? 0x00 : 0x01;
  b[4] = cfg.ripple ? 1 : 0;
  b[5] = cfg.enabledMask ?? (1 << count) - 1;
  b[6] = cfg.angleSnap ? 1 : 0;
  b[7] = cfg.motionSync ? 1 : 0;
  for (let i = 0; i < DPI_SLOTS; i++) {
    const dpi = cfg.dpi[i] ?? DPI_MIN;
    if (dpi < DPI_MIN || dpi > DPI_MAX || dpi % DPI_STEP) throw new RangeError(`Stage ${i + 1}: DPI ${dpi} must be a multiple of 50 between 50 and 26000`);
    const raw = dpi / DPI_STEP - 1;
    b[8 + i] = raw & 0xff;
    b[16 + i] = (raw >> 8) & 0xff;
  }
  b[24] = cfg.activeStage + 1;
  for (let i = 0; i < DPI_SLOTS; i++) b.set(hexToRgb(cfg.colors[i]), 25 + i * 3);
  b[49] = 0x01;
  return applyCheck(b, REPORT.SENSOR);
}

export function buildPower(cfg) {
  const sleepRaw = Math.round(cfg.sleepMin * 2);
  const deep = Math.round(cfg.deepSleepMin);
  const debounceRaw = Math.round(cfg.keyResponseMs / 2);
  if (sleepRaw < 1 || sleepRaw > 60) throw new RangeError('Sleep must be 0.5–30 minutes');
  if (deep < 1 || deep > 60) throw new RangeError('Deep sleep must be 1–60 minutes');
  if (debounceRaw < 1 || debounceRaw > 25) throw new RangeError('Key response must be 2–50 ms');

  const b = blank(REPORT.POWER);
  b[4] = (deep & 0xf0) | 0x03;
  b[5] = ((deep & 0x0f) << 4) | 0x08;
  b[8] = 0xff;
  b[9] = sleepRaw;
  b[10] = debounceRaw;
  return applyCheck(b, REPORT.POWER);
}

export function buildButtons(cfg) {
  if (cfg.buttons.length !== BUTTON_SLOTS) throw new RangeError('Button table needs 18 slots');
  const b = blank(REPORT.BUTTONS);
  cfg.buttons.forEach((trio, i) => b.set(trio.map((x) => x & 0xff), 3 + i * 3));
  return applyCheck(b, REPORT.BUTTONS);
}

// The vendor tool's apply order: commit header, then every settings block.
export function buildApplyBurst(cfg) {
  return [buildCommit(), buildSensor(cfg), buildPower(cfg), buildPolling(cfg.pollingHz), buildButtons(cfg)];
}

// ---------------------------------------------------------------- parsers --
// Used by the tests (round-trip against captures) and for decoding packets.

export function parseSensor(b) {
  const mask = b[5];
  const dpi = [];
  const colors = [];
  for (let i = 0; i < DPI_SLOTS; i++) {
    dpi.push((((b[16 + i] << 8) | b[8 + i]) + 1) * DPI_STEP);
    colors.push(rgbToHex(b[25 + i * 3], b[26 + i * 3], b[27 + i * 3]));
  }
  let stageCount = 0;
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) stageCount++;
  return {
    liftOffMm: b[3] === 0 ? 1 : 2, ripple: !!b[4], enabledMask: mask, stageCount,
    angleSnap: !!b[6], motionSync: !!b[7], dpi, activeStage: b[24] - 1, colors,
  };
}

export function parsePower(b) {
  return { sleepMin: b[9] / 2, deepSleepMin: (b[4] & 0xf0) | (b[5] >> 4), keyResponseMs: b[10] * 2 };
}

export function parsePolling(b) {
  const hz = Object.keys(POLLING_RATES).find((k) => POLLING_RATES[k] === b[3]);
  return { pollingHz: hz ? Number(hz) : null };
}

export function parseButtons(b) {
  const buttons = [];
  for (let i = 0; i < BUTTON_SLOTS; i++) buttons.push([b[3 + i * 3], b[4 + i * 3], b[5 + i * 3]]);
  return { buttons };
}

// --------------------------------------------------------- status reports --
// Input report 0x03 on the 0x000A collection: [0x03, kind, a, b, c].
// Two independent reverse-engineering efforts disagree on the battery fields,
// so this decodes conservatively and the UI always shows the raw frame too.

export function parseStatus(frame) {
  const [id, kind, a, flag] = frame;
  if (id !== 0x03 || frame.length < 5) return { type: 'unknown' };
  if (kind === 0x00 && a === 0x10 && flag >= 1 && flag <= 8) {
    return { type: 'dpi-stage', activeStage: flag - 1 };
  }
  if (kind === 0x10) {
    const volts = a / 16;
    if (volts < 2.5) return { type: 'battery-placeholder' };
    const onBattery = flag === 0x01;
    return { type: 'battery', onBattery, volts, percent: onBattery && volts <= 4.35 ? voltsToPercent(volts) : null };
  }
  return { type: 'unknown' };
}

// Rough single-cell Li-ion curve, anchored where the vendor app was seen to
// read 70 % at 4.00 V. The report only has ~15 steps across the usable range.
const CURVE = [[3.27, 0], [3.6, 10], [3.7, 25], [3.8, 45], [3.9, 58], [4.0, 70], [4.1, 85], [4.2, 100]];

export function voltsToPercent(v) {
  if (v <= CURVE[0][0]) return 0;
  for (let i = 1; i < CURVE.length; i++) {
    const [v1, p1] = CURVE[i];
    if (v <= v1) {
      const [v0, p0] = CURVE[i - 1];
      return Math.round(p0 + ((v - v0) / (v1 - v0)) * (p1 - p0));
    }
  }
  return 100;
}

// ------------------------------------------------------- keyboard shortcuts --
// Button action 0x11 carries [modifier mask, HID keyboard usage].

export const MODIFIER_BITS = { ctrl: 0x01, shift: 0x02, alt: 0x04, meta: 0x08 };

// KeyboardEvent.code -> HID usage (page 0x07).
export const HID_USAGE = (() => {
  const m = {};
  for (let i = 0; i < 26; i++) m['Key' + String.fromCharCode(65 + i)] = 0x04 + i;
  for (let i = 1; i <= 9; i++) m['Digit' + i] = 0x1e + i - 1;
  m.Digit0 = 0x27;
  for (let i = 1; i <= 12; i++) m['F' + i] = 0x3a + i - 1;
  Object.assign(m, {
    Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e,
    BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31, Semicolon: 0x33, Quote: 0x34,
    Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39, PrintScreen: 0x46,
    ScrollLock: 0x47, Pause: 0x48, Insert: 0x49, Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d,
    PageDown: 0x4e, ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
    Numpad1: 0x59, Numpad2: 0x5a, Numpad3: 0x5b, Numpad4: 0x5c, Numpad5: 0x5d, Numpad6: 0x5e,
    Numpad7: 0x5f, Numpad8: 0x60, Numpad9: 0x61, Numpad0: 0x62, NumpadEnter: 0x58,
  });
  return m;
})();

const USAGE_NAME = Object.fromEntries(
  Object.entries(HID_USAGE).map(([code, usage]) => [usage, code.replace(/^Key|^Digit/, '').replace(/^Arrow/, '')]),
);

export function describeSlot([code, mods, usage]) {
  if (code === ACTION_SHORTCUT) {
    const parts = [];
    if (mods & 0x11) parts.push('Ctrl');
    if (mods & 0x22) parts.push('Shift');
    if (mods & 0x44) parts.push('Alt');
    if (mods & 0x88) parts.push('Win');
    parts.push(USAGE_NAME[usage] ?? `0x${usage.toString(16)}`);
    return parts.join(' + ');
  }
  return ACTIONS.find((a) => a.code === code)?.label ?? `Unknown (0x${code.toString(16).padStart(2, '0')})`;
}

export function toHex(bytes) {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join(' ');
}
