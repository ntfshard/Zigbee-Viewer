# ZigbeeViewer

A static, browser-based tool hosted on GitHub Pages for inspecting and communicating with Zigbee devices directly over USB serial — no server, Home Assistant, or MQTT required.

**Live page:** https://ntfshard.github.io/Zigbee-Viewer/ *(enable GitHub Pages → Source: GitHub Actions in repo settings)*

## Features

- **Direct USB Serial (Web Serial API):** Connects straight to a Zigbee coordinator dongle from Chrome, Edge, or Opera over HTTPS.
- **Coordinator & Network Info:** Firmware version, IEEE & short address, role/state (`HOLD` / `ZB_COORD`), channel, PAN ID, extended PAN ID, associated device count, masked **Network Key** (reveal, copy, guarded update, random generator), and JSON backup.
- **Network Formation & Pairing:** Start/form a network on a fresh coordinator, open **Permit Join** with countdown timer, auto-interview endpoints/clusters/`Basic` info, and view everything in a foldable tree.
- **Live Data & Persistent Charts:** Read attributes on demand or click **Bind & Subscribe** for automatic push updates. All history is saved in browser **IndexedDB** and plotted as SVG time-series charts.
- **Extensible Device Profiles (Raw JSON):** Built-in declarative JSON profiles plus an in-app **Raw JSON Editor** with live validation, IndexedDB overrides, reset, import, and export.
- **Beginner-Friendly Tooltips:** Hover over `?` icons for plain-English explanations of Zigbee fields and states, plus human-readable descriptions in the live TX/RX serial log.

## Compatibility

- **Browser:** Chromium-based browsers supporting the Web Serial API (**Chrome**, **Edge**, **Opera**). Firefox and Safari are not supported.
- **Tested Coordinator:** TI **CC2652P1** (CH340 `USB\VID_1A86&PID_7523`, Z-Stack 2.7.1 / 3.x ZNP @ `115200` baud).
  - Coordinator protocols sit behind an adapter interface (`src/adapters/`), so additional protocols (e.g., Silicon Labs EZSP, deCONZ) can be added later.
- **Tested Device:** **IKEA VINDSTYRKA (`E2112`)** — Temperature (`0x0402`), Humidity (`0x0405`), PM2.5 (`0x042A`), and IKEA VOC Index (`0xFC7E`, streams after **Bind & Subscribe**).

## Local Development

Requires **Node.js LTS**.

```bash
git clone git@github.com:ntfshard/Zigbee-Viewer.git
cd Zigbee-Viewer
npm install
npm run dev
```

*(On Windows PowerShell if script execution is disabled, use `npm.cmd` instead of `npm`.)*

Open the printed `http://localhost:5173` URL in Chrome or Edge, click **Connect**, and select your coordinator's COM port.

## Build & GitHub Pages Deployment

```bash
npm run build
```

This runs:
1. `scripts/build-definitions-index.mjs` — generates `definitions/index.json` and mirrors `definitions/` into `public/definitions/`
2. `tsc --noEmit` — strict TypeScript check
3. `vite build` — outputs static site to `dist/`

Pushing to `main` automatically deploys `dist/` via `.github/workflows/deploy.yml`.  
One-time GitHub setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Adding Device Profiles

1. Edit or create a profile in the in-app **Device Profile Editor (Raw JSON)** and click **Save to Browser** to test immediately (stored in IndexedDB; overrides repo defaults).
2. Click **Export JSON** to download the `.json` file.
3. Place it in `definitions/devices/` and commit/push to `main` — GitHub Pages automatically bundles it for everyone.

Reference example: [`definitions/devices/ikea_vindstyrka.json`](definitions/devices/ikea_vindstyrka.json).

## Specification

See [`SPEC.md`](SPEC.md) for the full design and v1 scope.
