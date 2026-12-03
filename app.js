import * as P from './protocol.js';
import { X3Transport, DemoTransport } from './hid.js';

// ------------------------------------------------------------------ state --
// The mouse cannot report its settings, so this page is the source of truth.
// `cfg` is what the UI shows; `applied` is what was last written successfully.

const STORE = 'x3-driver:v1';
const demo = new URLSearchParams(location.search).has('demo');
const hid = demo ? new DemoTransport() : new X3Transport();

const saved = load();
let cfg = saved?.cfg ?? P.factoryConfig();
let applied = saved?.applied ?? null;

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s?.cfg) s.cfg = sanitize(s.cfg);
    return s;
  } catch {
    return null;
  }
}

function persist() {
  localStorage.setItem(STORE, JSON.stringify({ cfg, applied }));
}

// Fills missing fields from factory values and validates by building every report.
function sanitize(input) {
  const base = P.factoryConfig();
  const out = { ...base, ...input };
  out.dpi = base.dpi.map((d, i) => P.snapDpi(input.dpi?.[i] ?? d));
  out.colors = base.colors.map((c, i) => (/^#[0-9a-f]{6}$/i.test(input.colors?.[i]) ? input.colors[i] : c));
  out.buttons = base.buttons.map((b, i) => (Array.isArray(input.buttons?.[i]) && input.buttons[i].length === 3 ? input.buttons[i].map(Number) : b));
  delete out.enabledMask;
  P.buildApplyBurst(out); // throws on anything out of range
  return out;
}

const isDirty = () => JSON.stringify(cfg) !== JSON.stringify(applied);

function change(mutator, { rerender = false } = {}) {
  mutator(cfg);
  persist();
  if (rerender) render();
  else updateDirty();
}

// -------------------------------------------------------------------- dom --
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

function toast(msg, bad = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = 'toast'), bad ? 6000 : 2500);
}

function log(dir, bytes, note = '') {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  const line = `${time} ${dir} ${P.toHex(bytes)}${note ? '  ' + note : ''}\n`;
  const pre = $('log');
  pre.textContent = (line + pre.textContent).slice(0, 20000);
}

function banner(kind, title, html) {
  $('banners').append(el('div', { className: `banner ${kind}`, innerHTML: `<strong>${title}</strong>${html}` }));
}

function segmented(container, options, get, set) {
  container.replaceChildren(
    ...options.map(([value, label]) =>
      el('button', {
        type: 'button', textContent: label, role: 'radio',
        ariaChecked: String(get() === value),
        onclick: () => change(() => set(value), { rerender: true }),
      }),
    ),
  );
}

// ----------------------------------------------------------------- render --
function render() {
  // DPI stages
  $('stage-count').replaceChildren(
    ...Array.from({ length: P.DPI_SLOTS }, (_, i) => el('option', { value: i + 1, textContent: i + 1, selected: cfg.stageCount === i + 1 })),
  );
  $('dpi-list').replaceChildren(
    ...cfg.dpi.slice(0, cfg.stageCount).map((dpi, i) => {
      const number = el('input', { type: 'number', min: P.DPI_MIN, max: P.DPI_MAX, step: P.DPI_STEP, value: dpi, ariaLabel: `Stage ${i + 1} DPI` });
      const range = el('input', { type: 'range', min: P.DPI_MIN, max: P.DPI_MAX, step: P.DPI_STEP, value: dpi, ariaLabel: `Stage ${i + 1} DPI slider` });
      range.oninput = () => { number.value = range.value; change((c) => (c.dpi[i] = Number(range.value))); };
      number.onchange = () => {
        const v = P.snapDpi(number.value);
        number.value = range.value = v;
        change((c) => (c.dpi[i] = v));
      };
      return el('li', { className: 'dpi-row' + (cfg.activeStage === i ? ' active' : '') },
        el('input', { type: 'radio', name: 'active', checked: cfg.activeStage === i, ariaLabel: `Make stage ${i + 1} active`,
          onchange: () => change((c) => (c.activeStage = i), { rerender: true }) }),
        el('span', { className: 'stage', textContent: `Stage ${i + 1}` }),
        el('input', { type: 'color', value: cfg.colors[i], ariaLabel: `Stage ${i + 1} LED colour`,
          oninput: (e) => change((c) => (c.colors[i] = e.target.value)) }),
        range, number);
    }),
  );

  // Performance
  segmented($('polling'), [[125, '125 Hz'], [250, '250 Hz'], [500, '500 Hz'], [1000, '1000 Hz']], () => cfg.pollingHz, (v) => (cfg.pollingHz = v));
  segmented($('lod'), [[1, '1 mm'], [2, '2 mm']], () => cfg.liftOffMm, (v) => (cfg.liftOffMm = v));
  $('debounce').value = cfg.keyResponseMs;
  $('debounce-out').value = `${cfg.keyResponseMs} ms`;
  $('motion-sync').checked = cfg.motionSync;
  $('angle-snap').checked = cfg.angleSnap;
  $('ripple').checked = cfg.ripple;

  // Power
  $('sleep').value = cfg.sleepMin;
  $('sleep-out').value = fmtMinutes(cfg.sleepMin);
  $('deep').value = cfg.deepSleepMin;
  $('deep-out').value = fmtMinutes(cfg.deepSleepMin);

  renderButtons();
  updateDirty();
}

function fmtMinutes(m) {
  return m < 1 ? `${m * 60} s` : `${m} min`;
}

function renderButtons() {
  const groups = [...new Set(P.ACTIONS.map((a) => a.group))];
  $('buttons').replaceChildren(
    ...P.BUTTONS.map(({ name, slot }) => {
      const trio = cfg.buttons[slot];
      const select = el('select', { ariaLabel: `${name} button action` },
        ...groups.map((g) => el('optgroup', { label: g },
          ...P.ACTIONS.filter((a) => a.group === g).map((a) => el('option', { value: a.code, textContent: a.label })))));
      if (!P.ACTIONS.some((a) => a.code === trio[0])) {
        select.prepend(el('option', { value: trio[0], textContent: P.describeSlot(trio) }));
      }
      select.value = trio[0];
      select.onchange = () => {
        const code = Number(select.value);
        // A shortcut needs a key before it means anything; default to Ctrl+C.
        change((c) => (c.buttons[slot] = code === P.ACTION_SHORTCUT ? [code, 0x01, P.HID_USAGE.KeyC] : [code, 0, 0]), { rerender: true });
      };
      const row = el('div', { className: 'btn-row' }, el('span', { textContent: name }), select);
      if (trio[0] === P.ACTION_SHORTCUT) row.append(shortcutInput(slot, trio));
      return row;
    }),
  );
}

function shortcutInput(slot, trio) {
  const input = el('input', { type: 'text', readOnly: true, className: 'shortcut', value: P.describeSlot(trio),
    title: 'Click, then press the key combination', ariaLabel: 'Keyboard shortcut — click and press keys' });
  input.onfocus = () => { input.classList.add('listening'); input.value = 'Press a key combination…'; };
  input.onblur = () => { input.classList.remove('listening'); input.value = P.describeSlot(cfg.buttons[slot]); };
  input.onkeydown = (e) => {
    e.preventDefault();
    const usage = P.HID_USAGE[e.code];
    if (!usage) return; // modifier alone or unsupported key: keep listening
    const mods = (e.ctrlKey ? 0x01 : 0) | (e.shiftKey ? 0x02 : 0) | (e.altKey ? 0x04 : 0) | (e.metaKey ? 0x08 : 0);
    change((c) => (c.buttons[slot] = [P.ACTION_SHORTCUT, mods, usage]));
    input.blur();
  };
  return input;
}

function updateDirty() {
  const dirty = isDirty();
  const d = $('dirty');
  d.textContent = !applied ? 'Not yet applied to this mouse from this browser' : dirty ? 'Unsaved changes' : 'All changes applied';
  d.classList.toggle('pending', dirty);
  $('apply').disabled = !hid.connected || !dirty;
}

function setConnected(on, detail) {
  const s = $('status');
  s.classList.toggle('on', on);
  s.classList.toggle('off', !on);
  s.textContent = on ? `Connected · ${hid.mode}` : 'Not connected';
  $('connect').textContent = on ? 'Disconnect' : 'Connect mouse';
  if (!on) $('battery').hidden = true;
  if (!on && detail) toast(detail);
  updateDirty();
}

// ---------------------------------------------------------------- actions --
async function apply() {
  let packets;
  try {
    packets = P.buildApplyBurst(cfg);
  } catch (err) {
    return toast(err.message, true);
  }
  $('apply').disabled = true;
  try {
    await hid.sendAll(packets);
    applied = structuredClone(cfg);
    persist();
    toast('Settings applied');
  } catch (err) {
    toast(err.message, true);
    if (!hid.featureReportsDeclared) showWindowsNote();
  }
  updateDirty();
}

let windowsNoteShown = false;
function showWindowsNote() {
  if (windowsNoteShown) return;
  windowsNoteShown = true;
  banner('bad', 'The browser refused to write to the mouse',
    'The X3 firmware declares its settings channel in a way Chrome/Edge on <b>Windows</b> does not recognise, so writes are blocked there. ' +
    'This page works on Linux, macOS and ChromeOS. See the README for details.');
}

async function connectClicked() {
  try {
    if (hid.connected) return await hid.close();
    const ok = await hid.request();
    if (!ok) toast('No Attack Shark X3 selected');
  } catch (err) {
    if (err.name !== 'NotFoundError') toast(err.message, true);
  }
}

function onConnect() {
  setConnected(true);
  if (!hid.featureReportsDeclared && /Win/.test(navigator.platform)) showWindowsNote();
  if (!applied) toast('Connected. Review the settings, then Apply to sync the mouse with this page.');
  hid.requestStatus().catch(() => {});
}

function onStatus(frame) {
  const s = P.parseStatus(frame);
  let note = '';
  if (s.type === 'battery') {
    const b = $('battery');
    b.hidden = false;
    b.textContent = s.onBattery ? `Battery ≈ ${s.percent}%` : 'Charging / on cable';
    b.title = `Reported cell voltage ≈ ${s.volts.toFixed(2)} V. The X3 only reports voltage in 1/16 V steps, so the percentage is an estimate.`;
    note = `battery ${s.volts.toFixed(2)} V${s.onBattery ? ` ≈${s.percent}%` : ' (external power)'}`;
  } else if (s.type === 'dpi-stage' && s.activeStage < cfg.stageCount) {
    // The DPI button changed the active stage on the mouse itself.
    cfg.activeStage = s.activeStage;
    if (applied) applied.activeStage = s.activeStage;
    persist();
    render();
    note = `DPI button → stage ${s.activeStage + 1}`;
  }
  log('◀', frame, note);
}

function exportConfig() {
  const blob = new Blob([JSON.stringify({ format: 'attack-shark-x3', version: 1, cfg }, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: 'attack-shark-x3-settings.json' });
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importConfig(file) {
  try {
    const data = JSON.parse(await file.text());
    cfg = sanitize(data.cfg ?? data);
    persist();
    render();
    toast('Settings imported. Apply to send them to the mouse.');
  } catch (err) {
    toast(`Import failed: ${err.message}`, true);
  }
}

// ------------------------------------------------------------------ setup --
function wire() {
  $('connect').onclick = connectClicked;
  $('apply').onclick = apply;
  $('reset').onclick = () => {
    if (confirm('Reset every setting on this page to factory defaults? Nothing is sent until you click Apply.')) {
      change(() => (cfg = P.factoryConfig()), { rerender: true });
    }
  };
  $('export').onclick = exportConfig;
  $('import').onclick = () => $('import-file').click();
  $('import-file').onchange = (e) => e.target.files[0] && importConfig(e.target.files[0]).finally(() => (e.target.value = ''));

  $('stage-count').onchange = (e) => change((c) => {
    c.stageCount = Number(e.target.value);
    c.activeStage = Math.min(c.activeStage, c.stageCount - 1);
  }, { rerender: true });
  $('debounce').oninput = (e) => { $('debounce-out').value = `${e.target.value} ms`; change((c) => (c.keyResponseMs = Number(e.target.value))); };
  $('sleep').oninput = (e) => { $('sleep-out').value = fmtMinutes(Number(e.target.value)); change((c) => (c.sleepMin = Number(e.target.value))); };
  $('deep').oninput = (e) => { $('deep-out').value = fmtMinutes(Number(e.target.value)); change((c) => (c.deepSleepMin = Number(e.target.value))); };
  $('motion-sync').onchange = (e) => change((c) => (c.motionSync = e.target.checked));
  $('angle-snap').onchange = (e) => change((c) => (c.angleSnap = e.target.checked));
  $('ripple').onchange = (e) => change((c) => (c.ripple = e.target.checked));

  hid.addEventListener('connect', onConnect);
  hid.addEventListener('disconnect', (e) => setConnected(false, e.detail));
  hid.addEventListener('sent', (e) => log('▶', e.detail));
  hid.addEventListener('status', (e) => onStatus(e.detail));

  window.addEventListener('beforeunload', (e) => {
    if (hid.connected && applied && isDirty()) e.preventDefault();
  });
}

function init() {
  if (!X3Transport.supported && !demo) {
    banner('bad', 'This browser does not support WebHID',
      'Open this page in Chrome, Edge, Opera or another Chromium-based browser on desktop. Firefox and Safari cannot talk to USB HID devices. ' +
      'You can still <a href="?demo">try the demo</a>.');
    $('connect').disabled = true;
  } else if (!isSecureContext) {
    banner('bad', 'WebHID needs a secure page', 'Serve this page from <code>https://</code> or <code>http://localhost</code>.');
    $('connect').disabled = true;
  }
  if (demo) banner('info', 'Demo mode', 'No mouse is used. Packets are only logged. <a href="./">Leave demo</a>');
  banner('info', 'Settings live in this browser',
    'The X3 cannot report its current settings, so this page remembers what it last sent. If you change settings with another tool, click Apply here to bring the mouse back in line.');

  wire();
  render();
  if (X3Transport.supported || demo) hid.reconnect().catch(() => {});
}

init();
