// WebHID transport for the Attack Shark X3.
//
// The mouse exposes several HID interfaces. We need two collections:
//   usage page 0x000B  write-only feature reports (all settings)
//   usage page 0x000A  input report 0x03 (battery, DPI-button presses)
// Depending on the OS these arrive as one HIDDevice or several, so we open
// every granted device that matches and route by collection.

import { VENDOR_ID, PRODUCT_IDS, PRODUCT_ID_WIRED, CONFIG_USAGE_PAGE, STATUS_USAGE_PAGE, buildCommit } from './protocol.js';

const FILTERS = PRODUCT_IDS.flatMap((productId) => [
  { vendorId: VENDOR_ID, productId, usagePage: CONFIG_USAGE_PAGE },
  { vendorId: VENDOR_ID, productId, usagePage: STATUS_USAGE_PAGE },
]);

const hasPage = (d, page) => d.collections.some((c) => c.usagePage === page);
const isX3 = (d) => d.vendorId === VENDOR_ID && PRODUCT_IDS.includes(d.productId);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex4 = (n) => '0x' + n.toString(16).padStart(4, '0');

/** One line about what the browser exposes for a device, for the packet log. */
export function describeDevice(d) {
  const cols = d.collections.map((c) =>
    `page ${hex4(c.usagePage)} usage ${hex4(c.usage)} (in ${c.inputReports.length}, feature ${c.featureReports.length})`);
  return `"${d.productName || 'unnamed'}" PID ${hex4(d.productId)}: ${cols.join(', ') || 'no collections'}`;
}

export class X3Transport extends EventTarget {
  static get supported() {
    return typeof navigator !== 'undefined' && 'hid' in navigator;
  }

  constructor() {
    super();
    this.config = null; // HIDDevice that owns the 0x000B collection
    this.devices = [];
    this.onInput = (e) => {
      const frame = new Uint8Array(e.data.byteLength + 1);
      frame[0] = e.reportId;
      frame.set(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength), 1);
      this.dispatchEvent(new CustomEvent('status', { detail: frame }));
    };
    if (X3Transport.supported) {
      navigator.hid.addEventListener('disconnect', (e) => {
        if (this.devices.includes(e.device)) this.close('Mouse unplugged or receiver removed');
      });
      navigator.hid.addEventListener('connect', (e) => {
        if (!this.config && isX3(e.device)) this.reconnect().catch(() => {});
      });
    }
  }

  get connected() {
    return !!this.config;
  }

  get mode() {
    return this.config?.productId === PRODUCT_ID_WIRED ? 'Wired' : '2.4 GHz';
  }

  // Firmware descriptor quirk: Chrome on Windows enumerates no feature reports
  // for the config collection and may refuse to send them.
  get featureReportsDeclared() {
    const col = this.config?.collections.find((c) => c.usagePage === CONFIG_USAGE_PAGE);
    return !!col && col.featureReports.length > 0;
  }

  /** Shows the browser's device picker. Must be called from a user gesture. */
  async request() {
    await navigator.hid.requestDevice({ filters: FILTERS });
    return this.reconnect();
  }

  /** Re-opens previously granted devices without a prompt. */
  async reconnect() {
    const granted = (await navigator.hid.getDevices()).filter(isX3);
    if (!granted.length) return false;

    // If both cable and receiver are present, prefer the cable.
    granted.sort((a, b) => (b.productId === PRODUCT_ID_WIRED) - (a.productId === PRODUCT_ID_WIRED));
    const config = granted.find((d) => hasPage(d, CONFIG_USAGE_PAGE));
    if (!config) {
      // Seen on Windows: the mouse is listed, but Chrome hides the 0x000B
      // collection because the firmware declares no fields in it.
      const err = new Error('Chrome can see the mouse but not its settings channel, so it cannot change settings this way.');
      err.code = 'NO_CONFIG_CHANNEL';
      err.details = granted.map(describeDevice).join('; ');
      throw err;
    }
    const group = granted.filter((d) => d.productId === config.productId);

    for (const d of group) {
      if (!d.opened) await d.open();
      d.removeEventListener('inputreport', this.onInput);
      if (hasPage(d, STATUS_USAGE_PAGE)) d.addEventListener('inputreport', this.onInput);
    }
    this.devices = group;
    this.config = config;
    this.dispatchEvent(new CustomEvent('connect'));
    return true;
  }

  async close(reason) {
    for (const d of this.devices) {
      d.removeEventListener('inputreport', this.onInput);
      if (d.opened) await d.close().catch(() => {});
    }
    this.devices = [];
    this.config = null;
    this.dispatchEvent(new CustomEvent('disconnect', { detail: reason }));
  }

  /** Sends one full report (byte 0 = report ID). */
  async send(packet) {
    if (!this.config) throw new Error('Mouse not connected');
    this.dispatchEvent(new CustomEvent('sent', { detail: packet }));
    try {
      await this.config.sendFeatureReport(packet[0], packet.slice(1));
    } catch (err) {
      throw new Error(`Write of report 0x${packet[0].toString(16).padStart(2, '0')} failed: ${err.message}`);
    }
  }

  /** Sends packets in order with a short gap, as the vendor app does. */
  async sendAll(packets) {
    for (const p of packets) {
      await this.send(p);
      await sleep(20);
    }
  }

  /** The commit header also prompts a battery status report on 0x000A. */
  requestStatus() {
    return this.send(buildCommit());
  }
}

/** Stand-in used with ?demo: logs packets and fakes status frames. */
export class DemoTransport extends EventTarget {
  static supported = true;
  config = null;
  mode = 'Demo';
  featureReportsDeclared = true;
  get connected() { return !!this.config; }
  async request() { return this.reconnect(); }
  async reconnect() {
    this.config = {};
    this.dispatchEvent(new CustomEvent('connect'));
    setTimeout(() => this.emit([0x03, 0x10, 0x40, 0x01, 0x09]), 300);
    return true;
  }
  async close(reason) { this.config = null; this.dispatchEvent(new CustomEvent('disconnect', { detail: reason })); }
  async send(packet) {
    if (!this.config) throw new Error('Mouse not connected');
    (window.__sentPackets ??= []).push(Array.from(packet));
    this.dispatchEvent(new CustomEvent('sent', { detail: packet }));
  }
  async sendAll(packets) { for (const p of packets) await this.send(p); }
  async requestStatus() {
    await this.send(buildCommit());
    setTimeout(() => this.emit([0x03, 0x10, 0x40, 0x01, 0x09]), 100);
  }
  emit(bytes) { this.dispatchEvent(new CustomEvent('status', { detail: Uint8Array.from(bytes) })); }
}

/**
 * Windows: Chrome there refuses feature reports to this mouse, so packets go
 * to the local helper (windows/x3-helper.cmd), which calls HidD_SetFeature.
 */
export class HelperTransport extends EventTarget {
  static BASE = 'http://127.0.0.1:7331';
  static supported = true;
  config = null;
  featureReportsDeclared = true;
  seq = -1;

  get connected() { return !!this.config; }
  get mode() { return (this.config?.productId === PRODUCT_ID_WIRED ? 'Wired' : '2.4 GHz') + ' · via helper'; }

  async call(path, init = {}, timeoutMs = 4000) {
    const res = await fetch(HelperTransport.BASE + path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.json();
    if (!body.ok && body.ok !== undefined) throw new Error(body.error || `Helper error ${res.status}`);
    return body;
  }

  /** Returns the helper's /info, or null if it is not running. */
  async probe() {
    try {
      return await this.call('/info', {}, 1500);
    } catch {
      return null;
    }
  }

  async request() { return this.reconnect(); }

  async reconnect() {
    const info = await this.probe();
    if (!info) throw new Error('The Windows helper is not running. Start x3-helper.cmd, then click Connect.');
    if (!info.connected) throw new Error('The helper is running but cannot see the mouse. Plug in the receiver or the cable.');
    this.config = info;
    this.seq = (await this.call('/events?after=-1')).seq;
    this.dispatchEvent(new CustomEvent('connect'));
    this.pollEvents();
    return true;
  }

  async close(reason) {
    this.config = null;
    this.dispatchEvent(new CustomEvent('disconnect', { detail: reason }));
  }

  async pollEvents() {
    while (this.config) {
      try {
        const ev = await this.call(`/events?after=${this.seq}`, {}, 25000);
        if (!this.config) return;
        this.seq = ev.seq;
        for (const hex of ev.frames) {
          this.dispatchEvent(new CustomEvent('status', { detail: Uint8Array.from(hex.split(' '), (x) => parseInt(x, 16)) }));
        }
      } catch {
        if (!this.config) return;
        if (!(await this.probe())) return this.close('The Windows helper stopped');
        await sleep(1000);
      }
    }
  }

  async send(packet) { return this.sendAll([packet]); }

  async sendAll(packets) {
    if (!this.config) throw new Error('Mouse not connected');
    for (const p of packets) this.dispatchEvent(new CustomEvent('sent', { detail: p }));
    const body = packets.map((p) => Array.from(p, (x) => x.toString(16).padStart(2, '0')).join(' ')).join('\n');
    try {
      await this.call('/send', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body });
    } catch (err) {
      if (!(await this.probe())) await this.close('The Windows helper stopped');
      throw err;
    }
  }

  requestStatus() { return this.send(buildCommit()); }
}
