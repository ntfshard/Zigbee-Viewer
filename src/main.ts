import { ADAPTERS } from './adapters/registry';
import type {
  AttributeReportEvent,
  CoordinatorAdapter,
  NetworkInfo,
  SerialLogEntry,
} from './adapters/types';
import { ViewerDB, type DefinitionOverride, type DeviceRecord } from './store/db';
import { formatHex16 } from './transport/hex';
import { isWebSerialSupported } from './transport/webSerial';
import { renderLineChart, type ChartPoint } from './ui/chart';
import { zclDataTypeName } from './zcl/codec';
import {
  loadBundledDefinitions,
  type AttributeDef,
  type DeviceProfile,
  type LoadedDefinitions,
} from './zcl/definitions';
import { applyAttributeTransform, zclTypeNameToId } from './zcl/transform';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const adapterSelect = el<HTMLSelectElement>('adapter-select');
const baudSelect = el<HTMLSelectElement>('baud-select');
const connectBtn = el<HTMLButtonElement>('connect-btn');
const formBtn = el<HTMLButtonElement>('form-btn');
const refreshBtn = el<HTMLButtonElement>('refresh-btn');
const backupBtn = el<HTMLButtonElement>('backup-btn');
const permitBtn = el<HTMLButtonElement>('permit-btn');
const permitDuration = el<HTMLSelectElement>('permit-duration');
const permitStatus = el<HTMLElement>('permit-status');
const keyToggleBtn = el<HTMLButtonElement>('key-toggle-btn');
const keyCopyBtn = el<HTMLButtonElement>('key-copy-btn');
const keyEditBtn = el<HTMLButtonElement>('key-edit-btn');
const keyEditPanel = el<HTMLDivElement>('key-edit-panel');
const keyEditInput = el<HTMLInputElement>('key-edit-input');
const keyGenBtn = el<HTMLButtonElement>('key-gen-btn');
const keyApplyBtn = el<HTMLButtonElement>('key-apply-btn');
const keyCancelBtn = el<HTMLButtonElement>('key-cancel-btn');
const clearLogBtn = el<HTMLButtonElement>('clear-log-btn');
const autoScrollChk = el<HTMLInputElement>('autoscroll-chk');
const statusDot = el<HTMLSpanElement>('status-dot');
const unsupportedBanner = el<HTMLDivElement>('unsupported-banner');
const errorBanner = el<HTMLDivElement>('error-banner');
const logContainer = el<HTMLDivElement>('log-container');
const defsSummary = el<HTMLDivElement>('defs-summary');
const devicesTbody = el<HTMLTableSectionElement>('devices-tbody');
const deviceCount = el<HTMLElement>('device-count');
const stateTip = el<HTMLElement>('state-tip');
const selectedDeviceBadge = el<HTMLElement>('selected-device-badge');
const bindBtn = el<HTMLButtonElement>('bind-btn');
const readNowBtn = el<HTMLButtonElement>('read-now-btn');
const metricsGrid = el<HTMLDivElement>('metrics-grid');
const otherAttrsWrap = el<HTMLDivElement>('other-attrs-wrap');
const otherAttrsDiv = el<HTMLDivElement>('other-attrs');
const editorProfileSelect = el<HTMLSelectElement>('editor-profile-select');
const editorNewBtn = el<HTMLButtonElement>('editor-new-btn');
const editorImportBtn = el<HTMLButtonElement>('editor-import-btn');
const editorImportFile = el<HTMLInputElement>('editor-import-file');
const editorExportBtn = el<HTMLButtonElement>('editor-export-btn');
const editorTextarea = el<HTMLTextAreaElement>('editor-textarea');
const editorStatus = el<HTMLElement>('editor-status');
const editorResetBtn = el<HTMLButtonElement>('editor-reset-btn');
const editorSaveBtn = el<HTMLButtonElement>('editor-save-btn');

const fields = {
  status: el<HTMLElement>('ni-status'),
  firmware: el<HTMLElement>('ni-firmware'),
  ieee: el<HTMLElement>('ni-ieee'),
  short: el<HTMLElement>('ni-short'),
  state: el<HTMLElement>('ni-state'),
  channel: el<HTMLElement>('ni-channel'),
  pan: el<HTMLElement>('ni-pan'),
  extpan: el<HTMLElement>('ni-extpan'),
  assoc: el<HTMLElement>('ni-assoc'),
  key: el<HTMLElement>('ni-key'),
  keySource: el<HTMLElement>('ni-key-source'),
};

const STATE_EXPLANATIONS: Record<string, string> = {
  HOLD: 'HOLD: The coordinator is idle and has not formed a Zigbee network yet. Click "Start Network" to create one.',
  INIT: 'INIT: The coordinator is initializing.',
  COORD_STARTING: 'COORD_STARTING: The coordinator is currently forming the Zigbee network.',
  ZB_COORD: 'ZB_COORD: Active Zigbee coordinator running a live network. Ready to pair devices with Permit Join.',
};

let activeAdapter: CoordinatorAdapter | null = null;
let unsubs: Array<() => void> = [];
let currentInfo: NetworkInfo | null = null;
let revealKey = false;
let permitEndsAt = 0;
let permitTimer: number | null = null;
let loadedDefs: LoadedDefinitions = { index: null, clusters: {}, devices: [] };
let bundledProfiles: DeviceProfile[] = [];
let localOverrides = new Map<string, DefinitionOverride>();
let activeEditorId: string | null = null;
let savedDevices: DeviceRecord[] = [];
let selectedIeee: string | null = null;
const livePoints = new Map<string, ChartPoint[]>();
const liveMeta = new Map<string, { display: string; timestamp: number; dataType?: number }>();
const otherAttrValues = new Map<string, { label: string; value: string; timestamp: number }>();
const interviewingSet = new Set<string>();
const db = new ViewerDB();

const MAX_LOG_ROWS = 400;

function showError(msg: string | null): void {
  if (!msg) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = msg;
}

function appendLog(entry: SerialLogEntry): void {
  const row = document.createElement('div');
  row.className = 'log-row';

  const d = new Date(entry.timestamp);
  const ts = d.toTimeString().slice(0, 8) + '.' + d.getMilliseconds().toString().padStart(3, '0');

  const tsEl = document.createElement('span');
  tsEl.className = 'log-ts';
  tsEl.textContent = ts;

  const dirEl = document.createElement('span');
  dirEl.className = `log-dir ${entry.direction}`;
  dirEl.textContent = entry.direction;

  const msgEl = document.createElement('span');
  msgEl.textContent = entry.message;
  if (entry.hex) {
    const hexEl = document.createElement('span');
    hexEl.className = 'log-hex';
    hexEl.textContent = entry.hex;
    msgEl.appendChild(hexEl);
  }

  row.append(tsEl, dirEl, msgEl);
  logContainer.appendChild(row);

  while (logContainer.childElementCount > MAX_LOG_ROWS) {
    logContainer.firstElementChild?.remove();
  }
  if (autoScrollChk.checked) {
    logContainer.scrollTop = logContainer.scrollHeight;
  }
}

function matchProfile(dev: DeviceRecord): DeviceProfile | null {
  if (!dev.modelId) return null;
  return (
    loadedDefs.devices.find(
      (p) =>
        p.match.modelId === dev.modelId &&
        (!p.match.manufacturerName || p.match.manufacturerName === dev.manufacturerName),
    ) ?? null
  );
}

function renderDevices(): void {
  deviceCount.textContent = String(savedDevices.length);
  devicesTbody.innerHTML = '';

  if (savedDevices.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'empty';
    td.textContent = 'No devices paired yet. Open Permit Join and put your Zigbee device in pairing mode.';
    tr.appendChild(td);
    devicesTbody.appendChild(tr);
    return;
  }

  const sorted = [...savedDevices].sort((a, b) => b.lastSeen - a.lastSeen);
  for (const dev of sorted) {
    const tr = document.createElement('tr');
    if (dev.ieee === selectedIeee) tr.className = 'row-selected';

    const nameTd = document.createElement('td');
    const nameStr = dev.alias || dev.modelId || dev.ieee.slice(-6);
    const strong = document.createElement('strong');
    strong.textContent = nameStr;
    nameTd.appendChild(strong);
    if (interviewingSet.has(dev.ieee)) {
      const sp = document.createElement('span');
      sp.className = 'badge-warn';
      sp.style.marginLeft = '6px';
      sp.textContent = 'Interviewing…';
      nameTd.appendChild(sp);
    } else if (!dev.interviewed) {
      const sp = document.createElement('span');
      sp.className = 'badge-warn';
      sp.style.marginLeft = '6px';
      sp.textContent = 'Pending';
      nameTd.appendChild(sp);
    }

    const ieeeTd = document.createElement('td');
    ieeeTd.className = 'mono';
    ieeeTd.textContent = dev.ieee;

    const shortTd = document.createElement('td');
    shortTd.className = 'mono';
    shortTd.textContent = dev.shortAddr;

    const modelTd = document.createElement('td');
    const mLine = document.createElement('div');
    mLine.textContent = [dev.manufacturerName, dev.modelId].filter(Boolean).join(' / ') || 'Unknown';
    modelTd.appendChild(mLine);
    const profile = matchProfile(dev);
    if (profile) {
      const badge = document.createElement('span');
      badge.className = 'badge-ok';
      badge.textContent = `Profile: ${profile.name}`;
      modelTd.appendChild(badge);
    }

    const epTd = document.createElement('td');
    if (dev.endpoints && dev.endpoints.length > 0) {
      const profileClusters = profile?.endpoints ?? {};
      const totalIn = dev.endpoints.reduce((s, e) => s + e.inClusters.length, 0);
      const totalOut = dev.endpoints.reduce((s, e) => s + e.outClusters.length, 0);

      const rootTree = document.createElement('details');
      rootTree.className = 'tree';
      const rootSummary = document.createElement('summary');
      rootSummary.textContent = `${dev.endpoints.length} ep · ${totalIn} in, ${totalOut} out`;
      rootTree.appendChild(rootSummary);

      for (const ep of dev.endpoints) {
        const epTree = document.createElement('details');
        epTree.className = 'tree tree-child';
        const epSummary = document.createElement('summary');
        epSummary.textContent = `ep${ep.endpoint} (${formatHex16(ep.profileId)}) · ${ep.inClusters.length} in, ${ep.outClusters.length} out`;
        epTree.appendChild(epSummary);

        const renderClusterGroup = (groupName: string, ids: number[]) => {
          if (ids.length === 0) return;
          const groupTree = document.createElement('details');
          groupTree.className = 'tree tree-child';
          groupTree.open = true;
          const gSummary = document.createElement('summary');
          gSummary.textContent = `${groupName} (${ids.length})`;
          groupTree.appendChild(gSummary);

          const list = document.createElement('div');
          list.className = 'cluster-list tree-leaf';
          for (const c of ids) {
            const pill = document.createElement('span');
            pill.className = 'cluster-pill';
            const hex = formatHex16(c);
            const profName = profileClusters[String(ep.endpoint)]?.clusters[hex]?.name;
            const stdName = loadedDefs.clusters[hex]?.name;
            const known = profName ?? stdName;
            pill.textContent = known ? `${hex} ${known}` : hex;
            list.appendChild(pill);
          }
          groupTree.appendChild(list);
          epTree.appendChild(groupTree);
        };

        renderClusterGroup('IN (server)', ep.inClusters);
        renderClusterGroup('OUT (client)', ep.outClusters);
        rootTree.appendChild(epTree);
      }
      epTd.appendChild(rootTree);
    } else {
      epTd.textContent = '—';
    }

    const lqiTd = document.createElement('td');
    lqiTd.textContent = dev.lqi !== undefined ? String(dev.lqi) : '—';

    const actTd = document.createElement('td');
    const group = document.createElement('div');
    group.className = 'btn-group';
    const dataBtn = document.createElement('button');
    dataBtn.className = dev.ieee === selectedIeee ? 'btn primary small' : 'btn small';
    dataBtn.textContent = 'Data';
    dataBtn.addEventListener('click', () => {
      void selectDevice(dev.ieee);
    });
    const reBtn = document.createElement('button');
    reBtn.className = 'btn small';
    reBtn.textContent = 'Interview';
    reBtn.disabled = !activeAdapter || interviewingSet.has(dev.ieee);
    reBtn.addEventListener('click', () => {
      void runInterview(dev.ieee, parseInt(dev.shortAddr, 16));
    });
    const rmBtn = document.createElement('button');
    rmBtn.className = 'btn small';
    rmBtn.textContent = 'Remove';
    rmBtn.addEventListener('click', async () => {
      await db.deleteDevice(dev.ieee);
      savedDevices = savedDevices.filter((d) => d.ieee !== dev.ieee);
      if (selectedIeee === dev.ieee) {
        selectedIeee = null;
        renderMetrics();
      }
      renderDevices();
    });
    group.append(dataBtn, reBtn, rmBtn);
    actTd.appendChild(group);

    tr.append(nameTd, ieeeTd, shortTd, modelTd, epTd, lqiTd, actTd);
    devicesTbody.appendChild(tr);
  }
}

function historyKey(ieee: string, ep: number, clusterHex: string, attrHex: string): string {
  return `${ieee}|${ep}|${clusterHex}|${attrHex}`;
}

interface MetricSpec {
  ep: number;
  clusterHex: string;
  clusterId: number;
  attrHex: string;
  attrId: number;
  def: AttributeDef;
  bind: boolean;
}

function collectMetricSpecs(dev: DeviceRecord): MetricSpec[] {
  const profile = matchProfile(dev);
  const specs: MetricSpec[] = [];
  if (profile) {
    for (const [epStr, epDef] of Object.entries(profile.endpoints)) {
      const ep = Number(epStr);
      for (const [cHex, cDef] of Object.entries(epDef.clusters)) {
        const clusterId = parseInt(cHex, 16);
        const normC = formatHex16(clusterId);
        for (const [aHex, aDef] of Object.entries(cDef.attributes)) {
          const attrId = parseInt(aHex, 16);
          const normA = formatHex16(attrId);
          specs.push({
            ep,
            clusterHex: normC,
            clusterId,
            attrHex: normA,
            attrId,
            def: aDef,
            bind: Boolean(cDef.bind),
          });
        }
      }
    }
    return specs;
  }

  // Fallback: match standard clusters from discovered endpoints
  for (const ep of dev.endpoints ?? []) {
    for (const cId of ep.inClusters) {
      if (cId === 0x0000) continue; // skip Basic cluster in live charts
      const normC = formatHex16(cId);
      const cDef = loadedDefs.clusters[normC];
      if (!cDef) continue;
      for (const [aHex, aDef] of Object.entries(cDef.attributes)) {
        const attrId = parseInt(aHex, 16);
        specs.push({
          ep: ep.endpoint,
          clusterHex: normC,
          clusterId: cId,
          attrHex: formatHex16(attrId),
          attrId,
          def: aDef,
          bind: true,
        });
      }
    }
  }
  return specs;
}

function renderMetrics(): void {
  const dev = savedDevices.find((d) => d.ieee === selectedIeee) ?? null;
  if (!dev) {
    selectedDeviceBadge.textContent = 'No device selected';
    bindBtn.disabled = true;
    readNowBtn.disabled = true;
    metricsGrid.innerHTML = '';
    const msg = document.createElement('div');
    msg.className = 'muted';
    msg.textContent = 'Select a device above (or pair one) to view its live data and charts.';
    metricsGrid.appendChild(msg);
    otherAttrsWrap.hidden = true;
    return;
  }

  const label = dev.alias || dev.modelId || dev.ieee.slice(-6);
  selectedDeviceBadge.textContent = `${label} (${dev.shortAddr})`;
  const canQuery = Boolean(activeAdapter && currentInfo?.deviceState === 'ZB_COORD');
  bindBtn.disabled = !canQuery;
  readNowBtn.disabled = !canQuery;

  const specs = collectMetricSpecs(dev);
  metricsGrid.innerHTML = '';

  if (specs.length === 0) {
    const msg = document.createElement('div');
    msg.className = 'muted';
    msg.textContent = 'No chartable attributes defined for this device yet.';
    metricsGrid.appendChild(msg);
  } else {
    for (const s of specs) {
      const key = historyKey(dev.ieee, s.ep, s.clusterHex, s.attrHex);
      const meta = liveMeta.get(key);
      const pts = livePoints.get(key) ?? [];

      const card = document.createElement('div');
      card.className = 'metric-card';

      const top = document.createElement('div');
      top.className = 'metric-top';
      const lbl = document.createElement('span');
      lbl.className = 'metric-label';
      lbl.textContent = s.def.label ?? s.def.name;
      const metaEl = document.createElement('span');
      metaEl.className = 'metric-meta';
      metaEl.textContent = `${s.clusterHex}:${s.attrHex}`;
      top.append(lbl, metaEl);

      const valDiv = document.createElement('div');
      valDiv.className = 'metric-value';
      valDiv.textContent = meta ? meta.display : '—';
      if (s.def.unit) {
        const u = document.createElement('span');
        u.className = 'metric-unit';
        u.textContent = s.def.unit;
        valDiv.appendChild(u);
      }

      const chart = renderLineChart(pts, s.def.unit, s.def.transform?.precision);

      const foot = document.createElement('div');
      foot.className = 'metric-foot';
      const typeSpan = document.createElement('span');
      const actualType = meta?.dataType !== undefined ? zclDataTypeName(meta.dataType) : s.def.type;
      typeSpan.textContent = `type: ${actualType} · ${pts.length} pts`;
      const tsSpan = document.createElement('span');
      tsSpan.textContent = meta ? new Date(meta.timestamp).toTimeString().slice(0, 8) : 'never';
      foot.append(typeSpan, tsSpan);

      card.append(top, valDiv, chart, foot);
      metricsGrid.appendChild(card);
    }
  }

  // Other unmapped attributes
  const extras = Array.from(otherAttrValues.entries()).filter(([k]) => k.startsWith(dev.ieee + '|'));
  if (extras.length > 0) {
    otherAttrsWrap.hidden = false;
    otherAttrsDiv.innerHTML = '';
    for (const [, item] of extras) {
      const pill = document.createElement('span');
      pill.className = 'other-pill';
      pill.textContent = `${item.label} = ${item.value}`;
      otherAttrsDiv.appendChild(pill);
    }
  } else {
    otherAttrsWrap.hidden = true;
  }
}

async function selectDevice(ieee: string): Promise<void> {
  selectedIeee = ieee;
  const dev = savedDevices.find((d) => d.ieee === ieee);
  if (dev) {
    const specs = collectMetricSpecs(dev);
    await Promise.all(
      specs.map(async (s) => {
        const key = historyKey(dev.ieee, s.ep, s.clusterHex, s.attrHex);
        const samples = await db.getHistory(key, 200).catch(() => []);
        const pts: ChartPoint[] = [];
        for (const sample of samples) {
          if (typeof sample.value === 'number') {
            pts.push({ t: sample.timestamp, v: sample.value });
          }
        }
        livePoints.set(key, pts);
        if (samples.length > 0) {
          const last = samples[samples.length - 1];
          const tVal = applyAttributeTransform(last.value, undefined);
          liveMeta.set(key, {
            display:
              s.def.transform?.precision !== undefined && typeof last.value === 'number'
                ? last.value.toFixed(s.def.transform.precision)
                : tVal.display,
            timestamp: last.timestamp,
          });
        }
      }),
    );
  }
  renderDevices();
  renderMetrics();
}

async function handleAttributeReport(ev: AttributeReportEvent): Promise<void> {
  const shortHex = formatHex16(ev.shortAddr);
  const dev = savedDevices.find((d) => d.shortAddr.toUpperCase() === shortHex.toUpperCase());
  if (!dev) return;

  const cHex = formatHex16(ev.clusterId);
  const aHex = formatHex16(ev.attrId);
  const key = historyKey(dev.ieee, ev.endpoint, cHex, aHex);

  // Update lastSeen & LQI
  dev.lastSeen = ev.timestamp;
  if (ev.lqi !== undefined) dev.lqi = ev.lqi;
  void db.putDevice(dev);

  const specs = collectMetricSpecs(dev);
  const match = specs.find((s) => s.ep === ev.endpoint && s.clusterHex === cHex && s.attrHex === aHex);

  if (match) {
    const tr = applyAttributeTransform(ev.value, match.def);
    liveMeta.set(key, {
      display: tr.display,
      timestamp: ev.timestamp,
      dataType: ev.dataType,
    });
    if (tr.numeric !== null) {
      const pts = livePoints.get(key) ?? [];
      pts.push({ t: ev.timestamp, v: tr.numeric });
      if (pts.length > 200) pts.shift();
      livePoints.set(key, pts);
      void db.addHistory({ key, timestamp: ev.timestamp, value: tr.numeric });
    }
    appendLog({
      timestamp: ev.timestamp,
      direction: 'INFO',
      message: `${match.def.label ?? match.def.name}: ${tr.display}${match.def.unit ? ' ' + match.def.unit : ''} (${cHex}:${aHex}, ${zclDataTypeName(ev.dataType)})`,
    });
  } else {
    const tr = applyAttributeTransform(ev.value);
    otherAttrValues.set(key, {
      label: `ep${ev.endpoint} ${cHex}:${aHex} (${zclDataTypeName(ev.dataType)})`,
      value: tr.display,
      timestamp: ev.timestamp,
    });
  }

  if (dev.ieee === selectedIeee) {
    renderMetrics();
  }
}

async function runInterview(ieee: string, shortAddr: number): Promise<void> {
  if (!activeAdapter || Number.isNaN(shortAddr)) return;
  if (interviewingSet.has(ieee)) return;
  interviewingSet.add(ieee);
  renderDevices();

  try {
    const res = await activeAdapter.interviewDevice(ieee, shortAddr);
    const existing = savedDevices.find((d) => d.ieee === ieee);
    const updated: DeviceRecord = {
      ieee,
      shortAddr: formatHex16(shortAddr),
      alias: existing?.alias,
      manufacturerName: res.manufacturerName ?? existing?.manufacturerName,
      modelId: res.modelId ?? existing?.modelId,
      swBuildId: res.swBuildId ?? existing?.swBuildId,
      endpoints: res.endpoints.length > 0 ? res.endpoints : existing?.endpoints,
      lqi: res.lqi ?? existing?.lqi,
      lastSeen: Date.now(),
      interviewed: res.endpoints.length > 0,
    };
    await db.putDevice(updated);
    const idx = savedDevices.findIndex((d) => d.ieee === ieee);
    if (idx >= 0) savedDevices[idx] = updated;
    else savedDevices.push(updated);
  } catch (err) {
    showError(`Interview failed for ${ieee}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    interviewingSet.delete(ieee);
    renderDevices();
  }
}

function renderKey(): void {
  if (!currentInfo?.networkKey) {
    fields.key.textContent = currentInfo ? 'Unavailable' : '—';
    keyToggleBtn.disabled = true;
    keyCopyBtn.disabled = true;
    keyEditBtn.disabled = !activeAdapter;
    if (!activeAdapter) keyEditPanel.hidden = true;
    fields.keySource.textContent = '';
    return;
  }
  fields.key.textContent = revealKey
    ? currentInfo.networkKey
    : '•'.repeat(currentInfo.networkKey.length);
  keyToggleBtn.textContent = revealKey ? 'Hide' : 'Reveal';
  keyToggleBtn.disabled = false;
  keyCopyBtn.disabled = false;
  keyEditBtn.disabled = !activeAdapter;
  if (!activeAdapter) keyEditPanel.hidden = true;
  fields.keySource.textContent = currentInfo.networkKeySource
    ? `Key source: ${currentInfo.networkKeySource}`
    : '';
}

function updatePermitUi(): void {
  if (!activeAdapter || currentInfo?.deviceState !== 'ZB_COORD') {
    permitBtn.disabled = true;
    permitBtn.textContent = 'Permit Join';
    permitStatus.textContent = !activeAdapter
      ? 'Connect a coordinator and start the network to pair devices.'
      : 'Click "Start Network" first so the coordinator forms a Zigbee network.';
    return;
  }
  permitBtn.disabled = false;
  const remaining = Math.ceil((permitEndsAt - Date.now()) / 1000);
  if (remaining > 0) {
    permitBtn.textContent = `Stop Join (${remaining}s)`;
    permitStatus.textContent = `Pairing is OPEN for ${remaining}s. Put your device in pairing mode now.`;
  } else {
    permitBtn.textContent = 'Permit Join';
    permitStatus.textContent = 'Pairing is closed. Click "Permit Join" to allow new devices to connect.';
    if (permitTimer !== null) {
      window.clearInterval(permitTimer);
      permitTimer = null;
    }
  }
}

function renderInfo(info: NetworkInfo | null): void {
  currentInfo = info;
  if (!info) {
    statusDot.classList.remove('connected');
    fields.status.textContent = 'Disconnected';
    fields.firmware.textContent = '—';
    fields.ieee.textContent = '—';
    fields.short.textContent = '—';
    fields.state.textContent = '—';
    fields.channel.textContent = '—';
    fields.pan.textContent = '—';
    fields.extpan.textContent = '—';
    fields.assoc.textContent = '—';
    formBtn.hidden = true;
    refreshBtn.disabled = true;
    backupBtn.disabled = true;
    connectBtn.textContent = 'Connect';
    permitEndsAt = 0;
    revealKey = false;
    stateTip.setAttribute(
      'data-tip',
      'Coordinator creates and manages the Zigbee network. HOLD means idle/unformed; ZB_COORD means active.',
    );
    renderKey();
    updatePermitUi();
    renderDevices();
    return;
  }

  statusDot.classList.add('connected');
  fields.status.textContent = 'Connected';
  fields.firmware.textContent = info.firmwareVersion;
  fields.ieee.textContent = info.coordinatorIeee;
  fields.short.textContent = info.shortAddr;
  fields.state.textContent = `${info.deviceType} (${info.deviceState})`;
  fields.channel.textContent = info.channel !== null ? String(info.channel) : '—';
  fields.pan.textContent = info.panId ?? '—';
  fields.extpan.textContent = info.extendedPanId ?? '—';
  fields.assoc.textContent = String(info.assocDeviceCount);
  formBtn.hidden = info.deviceState === 'ZB_COORD';
  refreshBtn.disabled = false;
  backupBtn.disabled = false;
  connectBtn.textContent = 'Disconnect';
  stateTip.setAttribute(
    'data-tip',
    STATE_EXPLANATIONS[info.deviceState] ?? `Device state: ${info.deviceState}`,
  );
  renderKey();
  updatePermitUi();
  renderDevices();
}

function profileIdFor(profile: DeviceProfile): string {
  return `device:${profile.match.manufacturerName ?? '*'}:${profile.match.modelId}`;
}

function rebuildEffectiveProfiles(): void {
  const map = new Map<string, DeviceProfile>();
  for (const p of bundledProfiles) {
    map.set(profileIdFor(p), p);
  }
  for (const ov of localOverrides.values()) {
    try {
      const parsed = JSON.parse(ov.json) as DeviceProfile;
      if (parsed?.match?.modelId && parsed?.endpoints) {
        map.set(profileIdFor(parsed), parsed);
      }
    } catch {
      // Skip malformed override
    }
  }
  loadedDefs = { ...loadedDefs, devices: Array.from(map.values()) };
}

function renderDefsSummary(): void {
  const clusterCount = Object.keys(loadedDefs.clusters).length;
  defsSummary.innerHTML = '';
  const summaryLine = document.createElement('div');
  summaryLine.textContent = `Bundled: ${clusterCount} standard cluster(s), ${bundledProfiles.length} repo profile(s) · IndexedDB: ${localOverrides.size} local override(s).`;
  defsSummary.appendChild(summaryLine);

  if (loadedDefs.devices.length > 0) {
    const ul = document.createElement('ul');
    ul.className = 'def-list';
    for (const dev of loadedDefs.devices) {
      const id = profileIdFor(dev);
      const li = document.createElement('li');
      const isOverridden = localOverrides.has(id);
      li.textContent = `${dev.name} (${dev.match.manufacturerName ?? '*'} / ${dev.match.modelId})${isOverridden ? ' [local override]' : ''}`;
      ul.appendChild(li);
    }
    defsSummary.appendChild(ul);
  }
}

function validateEditorJson(): DeviceProfile | null {
  try {
    const parsed = JSON.parse(editorTextarea.value) as DeviceProfile;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Root must be a JSON object');
    }
    if (!parsed.match?.modelId || !parsed.endpoints) {
      throw new Error('Missing required "match.modelId" or "endpoints"');
    }
    editorStatus.className = 'status-ok';
    editorStatus.textContent = `Valid profile: ${parsed.name ?? parsed.match.modelId}`;
    editorSaveBtn.disabled = false;
    return parsed;
  } catch (err) {
    editorStatus.className = 'status-err';
    editorStatus.textContent = `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`;
    editorSaveBtn.disabled = true;
    return null;
  }
}

function renderEditorSelect(): void {
  const prev = activeEditorId;
  editorProfileSelect.innerHTML = '';
  for (const p of loadedDefs.devices) {
    const id = profileIdFor(p);
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = `${p.name}${localOverrides.has(id) ? ' (local)' : ''}`;
    editorProfileSelect.appendChild(opt);
  }
  if (prev && loadedDefs.devices.some((p) => profileIdFor(p) === prev)) {
    editorProfileSelect.value = prev;
  } else if (loadedDefs.devices.length > 0) {
    activeEditorId = profileIdFor(loadedDefs.devices[0]);
    editorProfileSelect.value = activeEditorId;
  } else {
    activeEditorId = null;
  }
  loadProfileIntoEditor(activeEditorId);
}

function loadProfileIntoEditor(id: string | null): void {
  activeEditorId = id;
  if (!id) {
    editorTextarea.value = '';
    editorResetBtn.disabled = true;
    editorStatus.className = 'muted';
    editorStatus.textContent = 'Click "+ New" to create a profile.';
    editorSaveBtn.disabled = true;
    return;
  }
  const ov = localOverrides.get(id);
  const bundled = bundledProfiles.find((p) => profileIdFor(p) === id);
  const effective = loadedDefs.devices.find((p) => profileIdFor(p) === id);
  if (ov) {
    editorTextarea.value = ov.json;
  } else if (effective) {
    editorTextarea.value = JSON.stringify(effective, null, 2) + '\n';
  }
  editorResetBtn.disabled = !ov || !bundled;
  if (ov && !bundled) {
    editorResetBtn.disabled = false;
    editorResetBtn.textContent = 'Delete Local';
  } else {
    editorResetBtn.textContent = 'Reset to Default';
  }
  validateEditorJson();
}

async function init(): Promise<void> {
  for (const ad of ADAPTERS) {
    const opt = document.createElement('option');
    opt.value = ad.id;
    opt.textContent = ad.name;
    adapterSelect.appendChild(opt);
  }
  adapterSelect.addEventListener('change', () => {
    const desc = ADAPTERS.find((a) => a.id === adapterSelect.value);
    if (desc) baudSelect.value = String(desc.defaultBaudRate);
  });

  if (!isWebSerialSupported()) {
    unsupportedBanner.hidden = false;
    connectBtn.disabled = true;
  }

  const [defs, overrides, devices] = await Promise.all([
    loadBundledDefinitions(),
    db.getAllDefinitions().catch(() => []),
    db.getAllDevices().catch(() => []),
  ]);
  loadedDefs = defs;
  bundledProfiles = defs.devices;
  localOverrides = new Map(overrides.map((o) => [o.id, o]));
  savedDevices = devices;

  rebuildEffectiveProfiles();
  renderDefsSummary();
  renderEditorSelect();

  renderDevices();
  const preferred = savedDevices.find((d) => matchProfile(d) !== null) ?? savedDevices[0];
  if (preferred) {
    await selectDevice(preferred.ieee);
  } else {
    renderMetrics();
  }
}

function cleanupAdapter(): void {
  for (const fn of unsubs) fn();
  unsubs = [];
  activeAdapter = null;
}

connectBtn.addEventListener('click', async () => {
  showError(null);
  if (activeAdapter) {
    connectBtn.disabled = true;
    try {
      await activeAdapter.disconnect();
    } finally {
      cleanupAdapter();
      renderInfo(null);
      connectBtn.disabled = false;
    }
    return;
  }

  const desc = ADAPTERS.find((a) => a.id === adapterSelect.value) ?? ADAPTERS[0];
  const baudRate = Number(baudSelect.value) || desc.defaultBaudRate;

  try {
    const port = await navigator.serial.requestPort();
    const adapter = desc.create();
    unsubs.push(adapter.onLog(appendLog));
    unsubs.push(
      adapter.onDeviceJoined(async (ev) => {
        const existing = savedDevices.find((d) => d.ieee === ev.ieee);
        const rec: DeviceRecord = {
          ieee: ev.ieee,
          shortAddr: formatHex16(ev.shortAddr),
          alias: existing?.alias,
          manufacturerName: existing?.manufacturerName,
          modelId: existing?.modelId,
          swBuildId: existing?.swBuildId,
          endpoints: existing?.endpoints,
          lqi: ev.lqi ?? existing?.lqi,
          lastSeen: Date.now(),
          interviewed: existing?.interviewed ?? false,
        };
        await db.putDevice(rec);
        const idx = savedDevices.findIndex((d) => d.ieee === ev.ieee);
        if (idx >= 0) savedDevices[idx] = rec;
        else savedDevices.push(rec);
        renderDevices();
        // Wait briefly for the newly joined device to finish key exchange
        window.setTimeout(() => void runInterview(ev.ieee, ev.shortAddr), 1500);
      }),
    );
    unsubs.push(
      adapter.onDeviceLeft((ev) => {
        appendLog({ timestamp: Date.now(), direction: 'INFO', message: `Device left network: ${ev.ieee}` });
      }),
    );
    unsubs.push(
      adapter.onAttributeReport((ev) => {
        void handleAttributeReport(ev);
      }),
    );

    activeAdapter = adapter;
    connectBtn.disabled = true;
    fields.status.textContent = 'Connecting…';

    const info = await adapter.connect(port, baudRate);
    renderInfo(info);
    renderMetrics();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('No port selected')) {
      showError(msg);
      appendLog({ timestamp: Date.now(), direction: 'ERR', message: msg });
    }
    cleanupAdapter();
    renderInfo(null);
    renderMetrics();
  } finally {
    connectBtn.disabled = false;
  }
});

bindBtn.addEventListener('click', async () => {
  if (!activeAdapter || !currentInfo || !selectedIeee) return;
  const dev = savedDevices.find((d) => d.ieee === selectedIeee);
  if (!dev) return;
  showError(null);
  bindBtn.disabled = true;
  bindBtn.textContent = 'Binding…';
  try {
    const shortAddr = parseInt(dev.shortAddr, 16);
    const specs = collectMetricSpecs(dev).filter((s) => s.bind);
    const boundClusters = new Set<string>();
    for (const s of specs) {
      const key = `${s.ep}:${s.clusterHex}`;
      if (!boundClusters.has(key)) {
        boundClusters.add(key);
        await activeAdapter.bindCluster(
          dev.ieee,
          shortAddr,
          s.ep,
          s.clusterId,
          currentInfo.coordinatorIeee,
          1,
        );
      }
      const dt = zclTypeNameToId(s.def.type);
      if (dt !== null) {
        await activeAdapter.configureReporting(shortAddr, s.ep, s.clusterId, s.attrId, dt, 10, 300);
      }
    }
    appendLog({ timestamp: Date.now(), direction: 'INFO', message: `Bind & reporting configured for ${dev.modelId ?? dev.ieee}` });
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    bindBtn.disabled = false;
    bindBtn.textContent = 'Bind & Subscribe';
  }
});

readNowBtn.addEventListener('click', async () => {
  if (!activeAdapter || !selectedIeee) return;
  const dev = savedDevices.find((d) => d.ieee === selectedIeee);
  if (!dev) return;
  showError(null);
  readNowBtn.disabled = true;
  try {
    const shortAddr = parseInt(dev.shortAddr, 16);
    const specs = collectMetricSpecs(dev);
    const grouped = new Map<string, { ep: number; clusterId: number; attrIds: number[] }>();
    for (const s of specs) {
      const k = `${s.ep}:${s.clusterId}`;
      const entry = grouped.get(k) ?? { ep: s.ep, clusterId: s.clusterId, attrIds: [] };
      entry.attrIds.push(s.attrId);
      grouped.set(k, entry);
    }
    for (const g of grouped.values()) {
      await activeAdapter.readAttributes(shortAddr, g.ep, g.clusterId, g.attrIds);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    readNowBtn.disabled = false;
  }
});

formBtn.addEventListener('click', async () => {
  if (!activeAdapter) return;
  showError(null);
  formBtn.disabled = true;
  formBtn.textContent = 'Starting…';
  try {
    const info = await activeAdapter.formNetwork();
    renderInfo(info);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    formBtn.disabled = false;
    formBtn.textContent = 'Start Network';
  }
});

permitBtn.addEventListener('click', async () => {
  if (!activeAdapter) return;
  showError(null);
  const currentlyOpen = permitEndsAt > Date.now();
  const dur = currentlyOpen ? 0 : Number(permitDuration.value) || 120;
  permitBtn.disabled = true;
  try {
    await activeAdapter.setPermitJoin(dur);
    permitEndsAt = dur > 0 ? Date.now() + dur * 1000 : 0;
    if (dur > 0 && permitTimer === null) {
      permitTimer = window.setInterval(updatePermitUi, 500);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    updatePermitUi();
  }
});

refreshBtn.addEventListener('click', async () => {
  if (!activeAdapter) return;
  showError(null);
  refreshBtn.disabled = true;
  try {
    const info = await activeAdapter.refreshNetworkInfo();
    renderInfo(info);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    refreshBtn.disabled = false;
  }
});

keyToggleBtn.addEventListener('click', () => {
  revealKey = !revealKey;
  renderKey();
});

keyCopyBtn.addEventListener('click', async () => {
  if (!currentInfo?.networkKey) return;
  try {
    await navigator.clipboard.writeText(currentInfo.networkKey);
    appendLog({ timestamp: Date.now(), direction: 'INFO', message: 'Network key copied to clipboard' });
  } catch {
    showError('Could not copy to clipboard');
  }
});

keyEditBtn.addEventListener('click', () => {
  keyEditPanel.hidden = !keyEditPanel.hidden;
  if (!keyEditPanel.hidden) {
    keyEditInput.value = currentInfo?.networkKey ?? '';
    keyEditInput.focus();
  }
});

keyCancelBtn.addEventListener('click', () => {
  keyEditPanel.hidden = true;
});

keyGenBtn.addEventListener('click', () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  keyEditInput.value = Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
});

keyApplyBtn.addEventListener('click', async () => {
  if (!activeAdapter) return;
  showError(null);
  keyApplyBtn.disabled = true;
  try {
    const info = await activeAdapter.setNetworkKey(keyEditInput.value);
    keyEditPanel.hidden = true;
    revealKey = false;
    renderInfo(info);
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    keyApplyBtn.disabled = false;
  }
});

backupBtn.addEventListener('click', () => {
  if (!currentInfo) return;
  const blob = new Blob([JSON.stringify(currentInfo, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `zigbee-network-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

clearLogBtn.addEventListener('click', () => {
  logContainer.innerHTML = '';
});

// Raw JSON Profile Editor events
editorProfileSelect.addEventListener('change', () => {
  loadProfileIntoEditor(editorProfileSelect.value || null);
});

editorTextarea.addEventListener('input', () => {
  validateEditorJson();
});

editorNewBtn.addEventListener('click', () => {
  const dev = savedDevices.find((d) => d.ieee === selectedIeee);
  const template: DeviceProfile = {
    schemaVersion: 1,
    match: {
      manufacturerName: dev?.manufacturerName ?? 'ExampleCorp',
      modelId: dev?.modelId ?? 'NEW-MODEL',
    },
    name: dev?.modelId ? `${dev.manufacturerName ?? ''} ${dev.modelId}`.trim() : 'New Custom Device',
    endpoints: {
      '1': {
        clusters: {
          '0x0402': {
            bind: true,
            attributes: {
              '0x0000': {
                name: 'temperature',
                label: 'Temperature',
                type: 'int16',
                transform: { scale: 0.01, precision: 1 },
                unit: '°C',
                widget: 'chart',
              },
            },
          },
        },
      },
    },
  };
  editorTextarea.value = JSON.stringify(template, null, 2) + '\n';
  activeEditorId = profileIdFor(template);
  editorResetBtn.disabled = true;
  validateEditorJson();
});

editorSaveBtn.addEventListener('click', async () => {
  const parsed = validateEditorJson();
  if (!parsed) return;
  const id = profileIdFor(parsed);
  const formatted = JSON.stringify(parsed, null, 2) + '\n';
  const rec: DefinitionOverride = { id, json: formatted, updatedAt: Date.now() };
  await db.putDefinition(rec);
  localOverrides.set(id, rec);
  activeEditorId = id;
  editorTextarea.value = formatted;

  rebuildEffectiveProfiles();
  renderDefsSummary();
  renderEditorSelect();
  renderDevices();
  renderMetrics();
  appendLog({ timestamp: Date.now(), direction: 'INFO', message: `Saved local profile override: ${id}` });
});

editorResetBtn.addEventListener('click', async () => {
  if (!activeEditorId) return;
  await db.deleteDefinition(activeEditorId);
  localOverrides.delete(activeEditorId);
  rebuildEffectiveProfiles();
  renderDefsSummary();
  renderEditorSelect();
  renderDevices();
  renderMetrics();
  appendLog({ timestamp: Date.now(), direction: 'INFO', message: `Removed local override: ${activeEditorId}` });
});

editorExportBtn.addEventListener('click', () => {
  const parsed = validateEditorJson();
  if (!parsed) return;
  const slug = `${parsed.match.manufacturerName ?? 'device'}_${parsed.match.modelId}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const blob = new Blob([JSON.stringify(parsed, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

editorImportBtn.addEventListener('click', () => {
  editorImportFile.value = '';
  editorImportFile.click();
});

editorImportFile.addEventListener('change', async () => {
  const file = editorImportFile.files?.[0];
  if (!file) return;
  const text = await file.text();
  editorTextarea.value = text;
  const parsed = validateEditorJson();
  if (parsed) {
    activeEditorId = profileIdFor(parsed);
  }
});

// Viewport-clamped floating tooltip so popups never clip off-screen or behind scroll containers.
const floatingTip = document.createElement('div');
floatingTip.id = 'floating-tip';
floatingTip.setAttribute('role', 'tooltip');
floatingTip.hidden = true;
document.body.appendChild(floatingTip);

function showTip(target: HTMLElement): void {
  const text = target.getAttribute('data-tip');
  if (!text) return;
  floatingTip.textContent = text;
  floatingTip.hidden = false;

  const rect = target.getBoundingClientRect();
  const tipRect = floatingTip.getBoundingClientRect();
  const pad = 8;

  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

  let top = rect.top - tipRect.height - 8;
  if (top < pad) {
    top = rect.bottom + 8;
  }

  floatingTip.style.left = `${Math.round(left)}px`;
  floatingTip.style.top = `${Math.round(top)}px`;
}

function hideTip(): void {
  floatingTip.hidden = true;
}

document.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('.tip') as HTMLElement | null;
  if (target) showTip(target);
});
document.addEventListener('mouseout', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('.tip');
  if (target) hideTip();
});
document.addEventListener('focusin', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('.tip') as HTMLElement | null;
  if (target) showTip(target);
});
document.addEventListener('focusout', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('.tip');
  if (target) hideTip();
});

void init();
