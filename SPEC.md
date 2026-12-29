# ZigbeeViewer — Specification

**Status:** v1.0 — Implemented (M1–M5 complete, validated on CC2652P1 + IKEA VINDSTYRKA E2112)  
**Mode:** Spec-Driven Development  
**Hosting:** Static SPA on GitHub Pages (HTTPS, no backend required)

---

## 1. Overview

ZigbeeViewer is a browser-based tool hosted on GitHub Pages that connects directly to a USB Zigbee coordinator dongle via the **Web Serial API**. It lets users inspect and manage basic network settings (including network key), pair and inspect devices, visualize live and historical device data persisted in IndexedDB, and extend cluster/attribute decoding dynamically via declarative JSON definition files.

### Goals
- Zero-install static web app (GitHub Pages).
- Direct USB serial communication with a TI **CC2652P1** (Z-Stack ZNP) coordinator via Web Serial.
- View coordinator/network info and view/manage the **Network Key** (channel/PAN ID editing deferred to v2).
- Pair devices (Permit Join), automatically bind & interview clusters, and read/visualize live + historical attribute data.
- Hot-extensible cluster/attribute definitions via a **raw JSON editor** (saved in IndexedDB) and repo-committed JSON files deployed with the app.
- First validated reference device: **IKEA VINDSTYRKA (`E2112`)** (exercises both standard ZCL and manufacturer-specific clusters).

### Non-Goals (for v1)
- Always-on home automation server / rules engine / MQTT broker.
- Editing channel, PAN ID, or extended PAN ID from scratch (read-only in v1; editable in v2).
- Supporting non-TI coordinator firmwares (EZSP, deCONZ) in v1 — keep adapter interface extensible for future additions.
- Non-Chromium browsers lacking Web Serial API (show clear unsupported-browser notice instead).
- Visual/form-based profile builder (raw JSON editor in v1 to keep it simple).
- Executing arbitrary user-uploaded JavaScript from external sources.

---

## 2. Tech Stack & Browser Compatibility

- **Stack:** Durable, minimal, framework-free static setup:
  - **TypeScript + Vite** (builds static assets to `dist/` for GitHub Pages)
  - **Plain CSS** (no heavy UI framework churn)
  - **Lightweight charting library** (e.g., `uPlot` or `Chart.js`) for time-series graphs
  - **Browser storage:** **IndexedDB** (attribute history, device metadata/aliases, local JSON definition overrides)
- **Browser API:** Web Serial API (`navigator.serial`) — Chromium-based browsers (Chrome, Edge, Opera) over HTTPS (GitHub Pages provides HTTPS).
- **Target v1 Hardware:**
  - **Chip:** TI **CC2652P1** running **Z-Stack (ZNP / MT)** firmware
  - **USB-to-UART bridge:** WCH CH340 (`USB\VID_1A86&PID_7523`, `REV_0264`)
  - **Serial settings:** `115200` baud, 8N1, no flow control (configurable in UI)
  - **Adapter abstraction:** Keep protocol framing behind an `Adapter` interface so EZSP/deCONZ can be added later without changing UI or ZCL layers.

---

## 3. Core Functional Requirements

### 3.1 Serial Connection & ZNP Transport
- Select COM/serial port via `navigator.serial.requestPort()`.
- Default baud rate `115200` (editable).
- Implement TI ZNP MT framing (`SOF 0xFE` + `LEN` + `CMD0` + `CMD1` + `DATA` + `FCS` XOR checksum), with `SYS_PING` / `SYS_VERSION` / `UTIL_GET_DEVICE_INFO` handshake.
- Display connection state, Z-Stack firmware version, coordinator IEEE address, and toggleable raw serial RX/TX debug log.
- Graceful disconnect and reconnect handling.

### 3.2 Network Properties (v1)
- Read and display (read-only): Channel, PAN ID, Extended PAN ID, Coordinator IEEE & short address, device count.
- **Network Key (v1 focus):**
  - Read current network key from coordinator NVRAM (masked by default with reveal/copy toggle).
  - Provide a guarded action to update/set the network key (requires explicit user confirmation and warns that changing the key breaks pairing with already-joined devices unless updated across the network).
- Backup current network info (including key) as JSON.
- *Deferred to v2:* Editing channel, PAN ID, Extended PAN ID, and full coordinator re-commissioning wizard.

### 3.3 Device Pairing, Interview & Binding
- **Permit Join:** Enable/disable joining with countdown timer (e.g., 60s, 120s, 255s) via `ZDO_MGMT_PERMIT_JOIN_REQ`.
- **Discovery & Interview:** On device join (or manual re-interview), query:
  - Active endpoints (`ZDO_ACTIVE_EP_REQ`)
  - Simple descriptors (`ZDO_SIMPLE_DESC_REQ` — in/out clusters)
  - `Basic` cluster (`0x0000`: `manufacturerName`, `modelId`, `powerSource`, `swBuildId`)
- **Automatic Binding & Reporting:** For known/defined reportable clusters (e.g., Temperature, Humidity, PM2.5, IKEA VOC), support binding endpoint clusters to the coordinator (`ZDO_BIND_REQ`) and configuring attribute reporting so devices push updates automatically.
- **Device List:** IEEE address, short address, friendly alias (saved in IndexedDB), manufacturer, model, LQI, last seen timestamp, interview status.
- **Device Actions:** Read attribute, send ZCL command, bind/configure reporting, re-interview, leave/remove device.

### 3.4 Data Visualization & Persistence
- **Per-device dashboard:** Auto-generated cards for discovered/defined endpoints, clusters, and attributes.
- **Built-in widget types:**
  - Read-only value card (numeric with unit, boolean, enum label, string)
  - Time-series chart (persisted in **IndexedDB** across reloads; configurable time window)
  - Raw hex / byte inspector (fallback for unknown/undecoded attributes)
- **Live event stream / frame log:** Filterable by device, cluster, endpoint, and direction (RX/TX).

### 3.5 Extensible Cluster & Device Definitions (Raw JSON)

#### Existing Standards & Prior Art
- **Zigbee Cluster Library (ZCL):** Universal IDs, data types, and scaling for standard clusters.
- **deCONZ DDF (Device Description Files):** Declarative JSON mapping `manufacturerName` + `modelId` to clusters/attributes — safe, static, and repo-friendly.
- **Zigbee2MQTT (`zigbee-herdsman-converters`):** Largest open-source reference of device capabilities (`exposes`), though converters are JS modules rather than static JSON.
- **Home Assistant ZHA Quirks:** Python-based handlers (reference only).

#### Two-Layer Declarative Schema (JSON)
1. **ZCL Cluster Definitions (`definitions/clusters/*.json`):** Standard cluster/attribute dictionary (ID, name, ZCL data type, unit, scale, enum map).
2. **Device Profiles (`definitions/devices/<manufacturer>_<model>.json`):** Matches `manufacturerName` + `modelId`. Defines/overrides manufacturer-specific clusters, attributes, transforms (`scale`, `offset`, `precision`, `enumMap`, `bitmask`), reporting hints, and UI widgets (`value`, `chart`, `raw`).

#### Reference Profile — IKEA VINDSTYRKA (`E2112`)
```json
{
  "schemaVersion": 1,
  "match": {
    "manufacturerName": "IKEA of Sweden",
    "modelId": "VINDSTYRKA"
  },
  "name": "IKEA VINDSTYRKA (E2112)",
  "endpoints": {
    "1": {
      "clusters": {
        "0x0402": {
          "bind": true,
          "attributes": {
            "0x0000": {
              "name": "temperature",
              "label": "Temperature",
              "type": "int16",
              "transform": { "scale": 0.01, "precision": 1 },
              "unit": "°C",
              "widget": "chart"
            }
          }
        },
        "0x0405": {
          "bind": true,
          "attributes": {
            "0x0000": {
              "name": "humidity",
              "label": "Humidity",
              "type": "uint16",
              "transform": { "scale": 0.01, "precision": 1 },
              "unit": "%",
              "widget": "chart"
            }
          }
        },
        "0x042A": {
          "bind": true,
          "attributes": {
            "0x0000": {
              "name": "pm25",
              "label": "PM2.5",
              "type": "single",
              "transform": { "precision": 0 },
              "unit": "µg/m³",
              "widget": "chart"
            }
          }
        },
        "0xFC7E": {
          "name": "ikeaVoc",
          "bind": true,
          "attributes": {
            "0x0000": {
              "name": "vocIndex",
              "label": "VOC Index",
              "type": "single",
              "transform": { "precision": 0 },
              "unit": "idx",
              "widget": "chart"
            }
          }
        }
      }
    }
  }
}
```
*(Exact ZCL data types for `0x042A` and `0xFC7E` will be verified directly against live frames from the connected E2112 during M3.)*

#### Resolution & Raw JSON Editor Workflow
- **Precedence:** Local IndexedDB override → Repo device profile → Repo standard ZCL definition → Raw hex fallback.
- **Raw JSON editor in UI:** Edit definition JSON directly in a validated editor, save immediately to IndexedDB (takes effect without reload), reset to repo default, import `.json`, or export `.json` to commit into `definitions/`.
- **Repo deployment:** Build script auto-generates `definitions/index.json` so GitHub Pages loads all committed profiles statically.

---

## 4. Client-Side Storage & Security

- **IndexedDB stores:**
  - `devices` — IEEE, short address, descriptors, alias, last seen
  - `history` — timestamped readings keyed by `(ieee, endpoint, cluster, attribute)`
  - `definitions` — user-edited raw JSON overrides
- Network key is never sent anywhere outside the connected serial port and is masked in the UI by default.
- Declarative JSON definitions prevent arbitrary code execution (XSS).

---

## 5. High-Level Architecture

```
[ UI Layer (Connection, Network, Devices, Charts, Raw JSON Editor, Logs) ]
                                  |
        [ Definition Registry (ZCL + Profiles + IndexedDB Overrides) ]
                                  |
          [ Zigbee Core (ZCL Codec, Interviewer, Binder, Store) ]
                                  |
            [ Adapter Interface (v1: TI Z-Stack ZNP / MT) ]
                                  |
              [ Web Serial Transport (navigator.serial) ]
```

---

## 6. Proposed Repository Layout

```
zigbeeViewer/
├── SPEC.md
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── scripts/
│   └── build-definitions-index.mjs   # Generates definitions/index.json
├── definitions/
│   ├── index.json
│   ├── clusters/                     # Standard ZCL cluster JSON files
│   └── devices/
│       └── ikea_vindstyrka.json      # Reference device profile (E2112)
├── src/
│   ├── main.ts
│   ├── transport/                    # Web Serial wrapper
│   ├── adapters/znp/                 # TI Z-Stack ZNP/MT framing & commands
│   ├── zcl/                          # ZCL frame codec & definition loader
│   ├── store/                        # IndexedDB wrapper & state
│   └── ui/                           # Views, charts, raw JSON editor, logs
└── .github/workflows/
    └── deploy.yml                    # Build & deploy static site to GitHub Pages
```

---

## 7. Deployment

- GitHub Actions workflow (`deploy.yml`) runs `npm ci`, generates `definitions/index.json`, runs `npm run build`, and deploys `dist/` to **GitHub Pages**.

---

## 8. Milestones

1. **M1 — Project Setup, Connection & Network Info:** Vite + TS + GitHub Pages workflow; Web Serial connect; TI ZNP handshake on CC2652P1; read network info + masked network key; raw serial log view.
2. **M2 — Pairing, Interview & Binding:** Permit Join countdown; interview endpoints/clusters/`Basic`; device list saved to IndexedDB; pair IKEA VINDSTYRKA (`E2112`).
3. **M3 — Live Data, VINDSTYRKA Profile & Charts:** ZCL codec (read & report attributes); bundle standard clusters + `ikea_vindstyrka.json`; verify live frames from E2112 (Temp, Humidity, PM2.5, VOC); IndexedDB history + time-series charts.
4. **M4 — Raw JSON Definition Editor:** In-app raw JSON editor with validation, IndexedDB override saving, import/export `.json`, reset to default.
5. **M5 — Network Key Update & Polish:** Guarded network key update flow, network info backup JSON, device removal & re-interview.
