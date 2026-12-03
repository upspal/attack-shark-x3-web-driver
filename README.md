# Attack Shark X3 — Web Driver

A browser-based configurator for the Attack Shark X3 mouse. It talks to the mouse directly through
[WebHID](https://developer.mozilla.org/docs/Web/API/WebHID_API). There's nothing to install, no
build step and no server-side code. It's unofficial and not affiliated with Attack Shark.

## What it can set

| Area | Settings |
|---|---|
| DPI | 1–8 stages, 50–26000 DPI in steps of 50, active stage, LED colour per stage |
| Performance | Polling rate 125/250/500/1000 Hz, lift-off 1/2 mm, key response 2–50 ms, motion sync, angle snap, ripple control |
| Buttons | Remap all 5 buttons: clicks, back/forward, DPI ±/cycle, easy aim, fire, scroll, media keys, or any keyboard shortcut |
| Power | Sleep 30 s–30 min, deep sleep 1–60 min |
| Status | Battery estimate and charging state; follows presses of the on-mouse DPI button |
| Other | Export/import settings as JSON, factory reset, raw packet log |

It works over both the USB cable and the 2.4 GHz receiver. Bluetooth isn't supported, because the
mouse has no configuration channel over Bluetooth.

## Running it

WebHID only works on a secure page (`https://` or `http://localhost`) in a Chromium browser:
Chrome, Edge, Opera or Brave. Firefox and Safari don't support it.

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080. To try the interface without a mouse, open
http://localhost:8080/?demo.

To host it, copy the six files (`index.html`, `style.css`, `app.js`, `hid.js`, `protocol.js`,
`README.md`) to any static host with HTTPS, such as GitHub Pages or Netlify.

## Platform notes

**Linux:** by default only root can open the mouse's hidraw node. Add a udev rule once:

```bash
echo 'KERNEL=="hidraw*", ATTRS{idVendor}=="1d57", ATTRS{idProduct}=="fa6[01]", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/70-attack-shark-x3.rules
```

```bash
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Then unplug the receiver or cable and plug it back in.

**macOS and ChromeOS:** should work as is.

**Windows:** probably blocked. The firmware declares its settings channel (usage page `0x000B`)
without describing any feature-report fields. Chrome on Windows builds its report list from those
fields, finds none, and refuses the writes. The vendor app gets around this by calling
`HidD_SetFeature` directly. If Apply fails here, the page says so. The fix would be a tiny local
helper that relays packets to the mouse, or using the page from Linux, macOS or ChromeOS.

## How it works

- **No read-back.** The mouse only accepts settings; it can't report them. The vendor app works the
  same way. This page saves your settings in `localStorage` and re-sends them all on every Apply.
  If you change something with another tool, click Apply here to bring the mouse back in line.
- **Apply** sends five feature reports in the vendor app's order: `0x0C` header, `0x04` sensor/DPI,
  `0x05` power, `0x06` polling, `0x08` buttons.
- **Battery** comes from input report `0x03`, which reports cell voltage in 1/16 V steps. The
  percentage is an estimate from a Li-ion discharge curve and moves in coarse jumps.

| File | Role |
|---|---|
| `protocol.js` | Pure encoder/decoder for every report, with no browser dependencies |
| `hid.js` | WebHID transport, plus the demo transport behind `?demo` |
| `app.js` | UI, state and persistence |
| `test/` | Checks against 43 real packets captured from the vendor app |

```bash
npm test
```

## Not implemented yet

- **On-mouse macros** (report `0x09`). The format is documented upstream but not built here.
- **The other 13 button-table slots.** They aren't wired to physical buttons on the X3; this page
  keeps their factory values.

## Credits

The wire protocol was reverse-engineered by the community, chiefly
[prodmutant/Attack-Shark-X3](https://github.com/prodmutant/Attack-Shark-X3) (MIT), whose captured
packets are the test fixtures in `test/captured-packets.json`. Further cross-checking came from
[Eclipse-5214/x3web](https://github.com/Eclipse-5214/x3web) and
[DevITJAX/attack-shark-x3-web](https://github.com/DevITJAX/attack-shark-x3-web).

Use at your own risk. Every value is range-checked before sending, but this is reverse-engineered,
unofficial software.
