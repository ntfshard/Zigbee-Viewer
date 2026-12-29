import {
  bytesToHex,
  formatHex16,
  formatIeeeLE,
  parseIeeeToLE,
  readU16LE,
  readU32LE,
} from '../../transport/hex';
import { WebSerialTransport } from '../../transport/webSerial';
import {
  decodeZclFrame,
  decodeZclReadAttributesResponse,
  decodeZclReportAttributes,
  encodeZclConfigureReporting,
  encodeZclReadAttributes,
} from '../../zcl/codec';
import type {
  AttributeReportEvent,
  CoordinatorAdapter,
  DeviceInterviewResult,
  DeviceJoinedEvent,
  DeviceLeftEvent,
  EndpointDescriptor,
  NetworkInfo,
  RawFrameEvent,
  SerialLogEntry,
} from '../types';
import {
  describeZnpCmd,
  describeZnpFrame,
  encodeZnpFrame,
  ZnpFrameParser,
  ZnpSubsystem,
  ZnpType,
  type ZnpFrame,
} from './frame';

const NV_NWK_ACTIVE_KEY_INFO = 0x003a; // 1B seqNum + 16B key
const NV_PRECFGKEY = 0x0062; // 16B preconfigured network key

const DEV_STATE_NAMES: Record<number, string> = {
  0: 'HOLD',
  1: 'INIT',
  2: 'NWK_DISC',
  3: 'NWK_JOINING',
  4: 'NWK_REJOIN',
  5: 'END_DEVICE_UNAUTH',
  6: 'END_DEVICE',
  7: 'ROUTER',
  8: 'COORD_STARTING',
  9: 'ZB_COORD',
  10: 'NWK_ORPHAN',
};

interface PendingRequest {
  subsystem: ZnpSubsystem;
  cmd1: number;
  resolve: (frame: ZnpFrame) => void;
  reject: (err: Error) => void;
  timer: number;
}

interface PendingAreq {
  subsystem: ZnpSubsystem;
  cmd1: number;
  predicate: (frame: ZnpFrame) => boolean;
  resolve: (frame: ZnpFrame) => void;
  reject: (err: Error) => void;
  timer: number;
}

export class ZnpAdapter implements CoordinatorAdapter {
  readonly id = 'znp';
  readonly name = 'TI Z-Stack (ZNP / CC2652P)';
  readonly defaultBaudRate = 115200;

  private transport = new WebSerialTransport();
  private parser = new ZnpFrameParser();
  private pending: PendingRequest | null = null;
  private reqChain: Promise<unknown> = Promise.resolve();
  private pendingAreqs = new Set<PendingAreq>();
  private zclSeq = 1;
  private afEpRegistered = false;

  private logCbs = new Set<(entry: SerialLogEntry) => void>();
  private frameCbs = new Set<(frame: RawFrameEvent) => void>();
  private joinedCbs = new Set<(ev: DeviceJoinedEvent) => void>();
  private leftCbs = new Set<(ev: DeviceLeftEvent) => void>();
  private attrCbs = new Set<(ev: AttributeReportEvent) => void>();

  private unsubData: (() => void) | null = null;
  private unsubErr: (() => void) | null = null;
  private lastVersion: {
    firmwareVersion: string;
    productId: number;
    transportRev: number;
  } | null = null;

  onLog(cb: (entry: SerialLogEntry) => void): () => void {
    this.logCbs.add(cb);
    return () => this.logCbs.delete(cb);
  }

  onFrame(cb: (frame: RawFrameEvent) => void): () => void {
    this.frameCbs.add(cb);
    return () => this.frameCbs.delete(cb);
  }

  onDeviceJoined(cb: (ev: DeviceJoinedEvent) => void): () => void {
    this.joinedCbs.add(cb);
    return () => this.joinedCbs.delete(cb);
  }

  onDeviceLeft(cb: (ev: DeviceLeftEvent) => void): () => void {
    this.leftCbs.add(cb);
    return () => this.leftCbs.delete(cb);
  }

  onAttributeReport(cb: (ev: AttributeReportEvent) => void): () => void {
    this.attrCbs.add(cb);
    return () => this.attrCbs.delete(cb);
  }

  private log(direction: SerialLogEntry['direction'], message: string, hex?: string): void {
    const entry: SerialLogEntry = { timestamp: Date.now(), direction, message, hex };
    for (const cb of this.logCbs) cb(entry);
  }

  private emitFrame(direction: 'TX' | 'RX', bytes: Uint8Array, summary: string): void {
    const ev: RawFrameEvent = { timestamp: Date.now(), direction, bytes, summary };
    for (const cb of this.frameCbs) cb(ev);
  }

  async connect(port: SerialPort, baudRate: number): Promise<NetworkInfo> {
    this.parser.reset();
    this.lastVersion = null;
    this.afEpRegistered = false;
    this.log('INFO', `Opening ${WebSerialTransport.describePort(port)} @ ${baudRate} baud...`);

    this.unsubData = this.transport.onData((bytes) => this.handleIncoming(bytes));
    this.unsubErr = this.transport.onError((err) => {
      this.log('ERR', `Serial error: ${err.message}`);
      this.rejectAll(err);
    });

    try {
      await this.transport.open(port, baudRate);
      // Give USB-UART bridge / MCU time to settle after releasing DTR/RTS
      await new Promise((r) => setTimeout(r, 400));

      // Opening the port can reset the CC2652P; Z-Stack 3.x takes ~3s to boot and emit SYS_RESET_IND.
      let pingOk = false;
      const maxAttempts = 6;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          await this.request(ZnpSubsystem.SYS, 0x01, new Uint8Array(0), 1200);
          pingOk = true;
          break;
        } catch (err) {
          if (attempt === maxAttempts) throw err;
          this.log('INFO', `Waiting for coordinator boot (${attempt}/${maxAttempts})...`);
        }
      }
      if (!pingOk) throw new Error('Coordinator did not respond to SYS_PING');
      this.log('INFO', 'ZNP handshake OK (SYS_PING)');

      const info = await this.refreshNetworkInfo();
      if (info.deviceState === 'ZB_COORD') {
        await this.ensureCoordinatorEndpoint();
      }
      return info;
    } catch (err) {
      await this.disconnect();
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.rejectAll(new Error('Disconnected'));
    this.unsubData?.();
    this.unsubErr?.();
    this.unsubData = null;
    this.unsubErr = null;
    this.afEpRegistered = false;
    if (this.transport.isOpen) {
      await this.transport.close();
      this.log('INFO', 'Serial port closed');
    }
    this.parser.reset();
  }

  async refreshNetworkInfo(): Promise<NetworkInfo> {
    if (!this.lastVersion) {
      const ver = await this.request(ZnpSubsystem.SYS, 0x02);
      const transportRev = ver.data[0] ?? 0;
      const productId = ver.data[1] ?? 0;
      const major = ver.data[2] ?? 0;
      const minor = ver.data[3] ?? 0;
      const maint = ver.data[4] ?? 0;
      const rev = ver.data.length >= 9 ? readU32LE(ver.data, 5) : null;
      const firmwareVersion =
        rev !== null
          ? `Z-Stack ${major}.${minor}.${maint} (rev ${rev})`
          : `Z-Stack ${major}.${minor}.${maint}`;
      this.lastVersion = { firmwareVersion, productId, transportRev };
      this.log('INFO', `Firmware: ${firmwareVersion} (product=${productId})`);
    }

    const devInfo = await this.request(ZnpSubsystem.UTIL, 0x00);
    const status = devInfo.data[0] ?? 0xff;
    if (status !== 0) {
      this.log('ERR', `UTIL_GET_DEVICE_INFO status=0x${status.toString(16)}`);
    }
    const coordinatorIeee =
      devInfo.data.length >= 9 ? formatIeeeLE(devInfo.data.slice(1, 9)) : 'Unknown';
    const shortAddr =
      devInfo.data.length >= 11 ? formatHex16(readU16LE(devInfo.data, 9)) : 'Unknown';
    const devTypeByte = devInfo.data[11] ?? 0;
    const devStateByte = devInfo.data[12] ?? 0;
    const assocDeviceCount = devInfo.data[13] ?? 0;
    const deviceType =
      devTypeByte & 0x01 ? 'Coordinator' : devTypeByte & 0x02 ? 'Router' : 'End Device';
    const deviceState = DEV_STATE_NAMES[devStateByte] ?? `STATE_${devStateByte}`;

    let channel: number | null = null;
    let panId: string | null = null;
    let extendedPanId: string | null = null;
    try {
      const nwk = await this.request(ZnpSubsystem.ZDO, 0x50, new Uint8Array(0), 2000);
      if (nwk.data.length >= 24) {
        panId = formatHex16(readU16LE(nwk.data, 3));
        extendedPanId = formatIeeeLE(nwk.data.slice(7, 15));
        channel = nwk.data[23];
      }
    } catch (err) {
      this.log(
        'INFO',
        `ZDO_EXT_NWK_INFO unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let networkKey: string | null = null;
    let networkKeySource: string | null = null;
    const activeKey = await this.readNvItem(NV_NWK_ACTIVE_KEY_INFO);
    if (activeKey && activeKey.length >= 17) {
      networkKey = bytesToHex(activeKey.slice(1, 17), '');
      networkKeySource = `NV_NWK_ACTIVE_KEY_INFO (0x003A, seq ${activeKey[0]})`;
    } else {
      const preCfg = await this.readNvItem(NV_PRECFGKEY);
      if (preCfg && preCfg.length >= 16) {
        networkKey = bytesToHex(preCfg.slice(0, 16), '');
        networkKeySource = 'NV_PRECFGKEY (0x0062)';
      }
    }

    return {
      ...this.lastVersion,
      coordinatorIeee,
      shortAddr,
      deviceType,
      deviceState,
      channel,
      panId,
      extendedPanId,
      networkKey,
      networkKeySource,
      assocDeviceCount,
    };
  }

  async setNetworkKey(hexKey: string): Promise<NetworkInfo> {
    const clean = hexKey.replace(/\s+/g, '').toUpperCase();
    if (!/^[0-9A-F]{32}$/.test(clean)) {
      throw new Error('Network key must be exactly 32 hexadecimal characters (16 bytes)');
    }
    const keyBytes = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      keyBytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }

    // Write preconfigured key (0x0062)
    await this.writeNvItem(NV_PRECFGKEY, keyBytes);

    // If an active key record already exists (0x003A), update it too while preserving seq+1
    const existingActive = await this.readNvItem(NV_NWK_ACTIVE_KEY_INFO);
    if (existingActive && existingActive.length >= 17) {
      const nextActive = new Uint8Array(17);
      nextActive[0] = (existingActive[0] + 1) & 0xff;
      nextActive.set(keyBytes, 1);
      await this.writeNvItem(NV_NWK_ACTIVE_KEY_INFO, nextActive);
    }

    this.log('INFO', 'Network key written to coordinator NVRAM. Re-pair existing devices if needed.');
    return await this.refreshNetworkInfo();
  }

  private async writeNvItem(id: number, value: Uint8Array): Promise<void> {
    const payload = new Uint8Array(4 + value.length);
    payload[0] = id & 0xff;
    payload[1] = (id >> 8) & 0xff;
    payload[2] = 0x00; // offset
    payload[3] = value.length;
    payload.set(value, 4);
    const resp = await this.request(ZnpSubsystem.SYS, 0x09, payload, 3000);
    const status = resp.data[0] ?? 0xff;
    if (status !== 0) {
      throw new Error(`NV write 0x${id.toString(16)} failed (status=0x${status.toString(16)})`);
    }
  }

  async formNetwork(): Promise<NetworkInfo> {
    this.log('INFO', 'Starting coordinator network formation (BDB)...');
    // Register coordinator endpoint 1 (Home Automation 0x0104)
    await this.ensureCoordinatorEndpoint();

    // Set primary channel mask (11-26: 0x07FFF800) so Z-Stack picks a clean channel
    const chPayload = new Uint8Array([0x01, 0x00, 0xf8, 0xff, 0x07]);
    try {
      await this.request(ZnpSubsystem.APP_CNF, 0x08, chPayload, 2000);
    } catch {
      // Non-fatal; firmware default channel mask still works
    }

    // Start waiting for ZDO_STATE_CHANGE_IND (0xC0) with state 9 (ZB_COORD)
    const stateWait = this.waitForAreq(
      ZnpSubsystem.ZDO,
      0xc0,
      (f) => f.data[0] === 0x09,
      15000,
    ).catch(() => null);

    // APP_CNF_BDB_START_COMMISSIONING mode 0x04 = Network Formation
    await this.request(ZnpSubsystem.APP_CNF, 0x05, new Uint8Array([0x04]), 5000);
    const ind = await stateWait;
    if (ind) {
      this.log('INFO', 'Coordinator network formed (ZB_COORD)');
    } else {
      this.log('INFO', 'Waiting for state change timed out; refreshing status...');
    }

    await new Promise((r) => setTimeout(r, 300));
    return await this.refreshNetworkInfo();
  }

  async setPermitJoin(durationSeconds: number): Promise<void> {
    const dur = Math.max(0, Math.min(254, Math.floor(durationSeconds)));
    // ZDO_MGMT_PERMIT_JOIN_REQ: addrMode=0x0F (broadcast), dstAddr=0xFFFC, duration, tcSignificance=0x00
    const payload = new Uint8Array([0x0f, 0xfc, 0xff, dur, 0x00]);
    const resp = await this.request(ZnpSubsystem.ZDO, 0x36, payload, 3000);
    const status = resp.data[0] ?? 0xff;
    if (status !== 0) {
      throw new Error(`Permit Join failed with status 0x${status.toString(16)}`);
    }

    // Z-Stack 3.x: also kick BDB Network Steering when opening permit join
    if (dur > 0) {
      try {
        await this.request(ZnpSubsystem.APP_CNF, 0x05, new Uint8Array([0x02]), 3000);
      } catch {
        // Some builds only need ZDO_MGMT_PERMIT_JOIN_REQ
      }
      this.log('INFO', `Permit Join OPEN for ${dur}s`);
    } else {
      this.log('INFO', 'Permit Join CLOSED');
    }
  }

  async interviewDevice(ieee: string, shortAddr: number): Promise<DeviceInterviewResult> {
    await this.ensureCoordinatorEndpoint();
    this.log('INFO', `Interviewing ${ieee} (${formatHex16(shortAddr)})...`);

    const addrLo = shortAddr & 0xff;
    const addrHi = (shortAddr >> 8) & 0xff;

    // 1. Active Endpoints
    const epWait = this.waitForAreq(
      ZnpSubsystem.ZDO,
      0x85,
      (f) => f.data.length >= 6 && readU16LE(f.data, 3) === shortAddr,
      6000,
    );
    await this.request(ZnpSubsystem.ZDO, 0x05, new Uint8Array([addrLo, addrHi, addrLo, addrHi]));
    const epResp = await epWait;
    const epStatus = epResp.data[2];
    const epCount = epResp.data[5];
    const epList =
      epStatus === 0 ? Array.from(epResp.data.slice(6, 6 + epCount)) : [];

    // 2. Simple Descriptor for each endpoint
    const endpoints: EndpointDescriptor[] = [];
    for (const ep of epList) {
      try {
        const sdWait = this.waitForAreq(
          ZnpSubsystem.ZDO,
          0x84,
          (f) =>
            f.data.length >= 8 &&
            readU16LE(f.data, 3) === shortAddr &&
            f.data[6] === ep,
          6000,
        );
        await this.request(
          ZnpSubsystem.ZDO,
          0x04,
          new Uint8Array([addrLo, addrHi, addrLo, addrHi, ep]),
        );
        const sdResp = await sdWait;
        if (sdResp.data[2] !== 0 || sdResp.data.length < 13) continue;

        const profileId = readU16LE(sdResp.data, 7);
        const deviceId = readU16LE(sdResp.data, 9);
        let offset = 12;
        const inCount = sdResp.data[offset++] ?? 0;
        const inClusters: number[] = [];
        for (let i = 0; i < inCount && offset + 2 <= sdResp.data.length; i++, offset += 2) {
          inClusters.push(readU16LE(sdResp.data, offset));
        }
        const outCount = sdResp.data[offset++] ?? 0;
        const outClusters: number[] = [];
        for (let i = 0; i < outCount && offset + 2 <= sdResp.data.length; i++, offset += 2) {
          outClusters.push(readU16LE(sdResp.data, offset));
        }
        endpoints.push({ endpoint: ep, profileId, deviceId, inClusters, outClusters });
      } catch {
        this.log('INFO', `SimpleDesc timeout for ${formatHex16(shortAddr)} ep ${ep}`);
      }
    }

    // 3. Read Basic cluster (0x0000) manufacturerName (0x0004), modelId (0x0005), swBuildId (0x4000)
    let manufacturerName: string | undefined;
    let modelId: string | undefined;
    let swBuildId: string | undefined;
    let lqi: number | undefined;

    const basicEp = endpoints.find((e) => e.inClusters.includes(0x0000))?.endpoint ?? epList[0];
    if (basicEp !== undefined) {
      try {
        const zcl = encodeZclReadAttributes(this.zclSeq++ & 0xff, [0x0004, 0x0005, 0x4000]);
        const afResp = await this.sendAfDataAndWait(shortAddr, basicEp, 0x0000, zcl, 6000);
        if (afResp) {
          lqi = afResp.data[9];
          const msgLen = afResp.data[16];
          const zclPayload = afResp.data.slice(17, 17 + msgLen);
          const frame = decodeZclFrame(zclPayload);
          if (frame && frame.frameType === 0 && frame.commandId === 0x01) {
            const attrs = decodeZclReadAttributesResponse(frame.payload);
            for (const a of attrs) {
              if (a.status !== 0 || typeof a.value !== 'string') continue;
              if (a.attrId === 0x0004) manufacturerName = a.value;
              if (a.attrId === 0x0005) modelId = a.value;
              if (a.attrId === 0x4000) swBuildId = a.value;
            }
          }
        }
      } catch (err) {
        this.log(
          'INFO',
          `Basic cluster read failed for ${formatHex16(shortAddr)}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.log(
      'INFO',
      `Interview done: ${manufacturerName ?? '?'} / ${modelId ?? '?'} (${endpoints.length} ep)`,
    );
    return { ieee, shortAddr, endpoints, manufacturerName, modelId, swBuildId, lqi };
  }

  async readAttributes(
    shortAddr: number,
    endpoint: number,
    clusterId: number,
    attrIds: number[],
  ): Promise<void> {
    await this.ensureCoordinatorEndpoint();
    const zcl = encodeZclReadAttributes(this.zclSeq++ & 0xff, attrIds);
    await this.sendAfData(shortAddr, endpoint, clusterId, zcl);
  }

  async bindCluster(
    srcIeee: string,
    srcShort: number,
    srcEp: number,
    clusterId: number,
    dstIeee: string,
    dstEp = 1,
  ): Promise<boolean> {
    await this.ensureCoordinatorEndpoint();
    const payload = new Uint8Array(23);
    payload[0] = srcShort & 0xff;
    payload[1] = (srcShort >> 8) & 0xff;
    payload.set(parseIeeeToLE(srcIeee), 2);
    payload[10] = srcEp & 0xff;
    payload[11] = clusterId & 0xff;
    payload[12] = (clusterId >> 8) & 0xff;
    payload[13] = 0x03; // IEEE address mode
    payload.set(parseIeeeToLE(dstIeee), 14);
    payload[22] = dstEp & 0xff;

    const wait = this.waitForAreq(
      ZnpSubsystem.ZDO,
      0xa1, // ZDO_BIND_RSP
      (f) => f.data.length >= 3 && readU16LE(f.data, 0) === srcShort,
      6000,
    ).catch(() => null);

    await this.request(ZnpSubsystem.ZDO, 0x21, payload, 3000);
    const rsp = await wait;
    const ok = rsp !== null && rsp.data[2] === 0x00;
    this.log(
      ok ? 'INFO' : 'ERR',
      `Bind ${formatHex16(srcShort)} ep${srcEp} cluster ${formatHex16(clusterId)}: ${ok ? 'OK' : rsp ? `status=0x${rsp.data[2].toString(16)}` : 'timeout'}`,
    );
    return ok;
  }

  async configureReporting(
    shortAddr: number,
    endpoint: number,
    clusterId: number,
    attrId: number,
    dataType: number,
    minInterval = 10,
    maxInterval = 300,
  ): Promise<void> {
    await this.ensureCoordinatorEndpoint();
    const zcl = encodeZclConfigureReporting(
      this.zclSeq++ & 0xff,
      attrId,
      dataType,
      minInterval,
      maxInterval,
    );
    await this.sendAfData(shortAddr, endpoint, clusterId, zcl);
  }

  private async sendAfData(
    dstAddr: number,
    dstEp: number,
    clusterId: number,
    zclData: Uint8Array,
  ): Promise<void> {
    const payload = new Uint8Array(10 + zclData.length);
    payload[0] = dstAddr & 0xff;
    payload[1] = (dstAddr >> 8) & 0xff;
    payload[2] = dstEp & 0xff;
    payload[3] = 0x01; // srcEp
    payload[4] = clusterId & 0xff;
    payload[5] = (clusterId >> 8) & 0xff;
    payload[6] = this.zclSeq++ & 0xff; // transId
    payload[7] = 0x00; // options
    payload[8] = 0x1e; // radius
    payload[9] = zclData.length;
    payload.set(zclData, 10);
    await this.request(ZnpSubsystem.AF, 0x01, payload, 3000);
  }

  private async ensureCoordinatorEndpoint(): Promise<void> {
    if (this.afEpRegistered) return;
    // AF_REGISTER endpoint 1, profile 0x0104 (Home Automation), device 0x0005, no latency
    const payload = new Uint8Array([
      0x01, // endpoint
      0x04, 0x01, // profileId 0x0104 LE
      0x05, 0x00, // deviceId 0x0005 LE
      0x00, // deviceVersion
      0x00, // latencyReq
      0x00, // inClusterCount
      0x00, // outClusterCount
    ]);
    try {
      const resp = await this.request(ZnpSubsystem.AF, 0x00, payload, 2000);
      // 0x00 = success, 0xB8 = ZApsDuplicateEntry (already registered)
      if (resp.data[0] === 0x00 || resp.data[0] === 0xb8) {
        this.afEpRegistered = true;
      }
    } catch {
      // Ignore if firmware already has endpoint registered or rejects
    }
  }

  private async sendAfDataAndWait(
    dstAddr: number,
    dstEp: number,
    clusterId: number,
    zclData: Uint8Array,
    timeoutMs: number,
  ): Promise<ZnpFrame | null> {
    const seq = zclData[1];
    const wait = this.waitForAreq(
      ZnpSubsystem.AF,
      0x81, // AF_INCOMING_MSG
      (f) => {
        if (f.data.length < 18) return false;
        const cId = readU16LE(f.data, 2);
        const sAddr = readU16LE(f.data, 4);
        const sEp = f.data[6];
        const msgLen = f.data[16];
        const payload = f.data.slice(17, 17 + msgLen);
        const zcl = decodeZclFrame(payload);
        return (
          sAddr === dstAddr &&
          sEp === dstEp &&
          cId === clusterId &&
          zcl !== null &&
          zcl.seq === seq &&
          zcl.commandId === 0x01
        );
      },
      timeoutMs,
    ).catch(() => null);

    const payload = new Uint8Array(10 + zclData.length);
    payload[0] = dstAddr & 0xff;
    payload[1] = (dstAddr >> 8) & 0xff;
    payload[2] = dstEp & 0xff;
    payload[3] = 0x01; // srcEp
    payload[4] = clusterId & 0xff;
    payload[5] = (clusterId >> 8) & 0xff;
    payload[6] = this.zclSeq++ & 0xff; // transId
    payload[7] = 0x00; // options
    payload[8] = 0x1e; // radius (30)
    payload[9] = zclData.length;
    payload.set(zclData, 10);

    await this.request(ZnpSubsystem.AF, 0x01, payload, 3000);
    return await wait;
  }

  private async readNvItem(id: number): Promise<Uint8Array | null> {
    const payload = new Uint8Array([id & 0xff, (id >> 8) & 0xff, 0x00]);
    try {
      const resp = await this.request(ZnpSubsystem.SYS, 0x08, payload, 2000);
      const status = resp.data[0] ?? 0xff;
      const len = resp.data[1] ?? 0;
      if (status === 0 && len > 0 && resp.data.length >= 2 + len) {
        return resp.data.slice(2, 2 + len);
      }
      return null;
    } catch {
      return null;
    }
  }

  private request(
    subsystem: ZnpSubsystem,
    cmd1: number,
    data: Uint8Array = new Uint8Array(0),
    timeoutMs = 3000,
  ): Promise<ZnpFrame> {
    const run = () => this.sendRequestNow(subsystem, cmd1, data, timeoutMs);
    const p = this.reqChain.then(run, run);
    this.reqChain = p.catch(() => undefined);
    return p;
  }

  private async sendRequestNow(
    subsystem: ZnpSubsystem,
    cmd1: number,
    data: Uint8Array,
    timeoutMs: number,
  ): Promise<ZnpFrame> {
    const raw = encodeZnpFrame(ZnpType.SREQ, subsystem, cmd1, data);
    const hex = bytesToHex(raw);
    const summary = describeZnpCmd(ZnpType.SREQ, subsystem, cmd1, data.length);
    const cmdHex = '0x' + cmd1.toString(16).padStart(2, '0').toUpperCase();
    this.log('TX', summary, hex);
    this.emitFrame('TX', raw, summary);

    const responsePromise = new Promise<ZnpFrame>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.pending && this.pending.cmd1 === cmd1 && this.pending.subsystem === subsystem) {
          this.pending = null;
          reject(new Error(`Timeout waiting for SRSP sub=${subsystem} cmd=${cmdHex}`));
        }
      }, timeoutMs);
      this.pending = { subsystem, cmd1, resolve, reject, timer };
    });

    await this.transport.write(raw);
    return responsePromise;
  }

  private waitForAreq(
    subsystem: ZnpSubsystem,
    cmd1: number,
    predicate: (frame: ZnpFrame) => boolean,
    timeoutMs: number,
  ): Promise<ZnpFrame> {
    return new Promise((resolve, reject) => {
      const entry: PendingAreq = {
        subsystem,
        cmd1,
        predicate,
        resolve,
        reject,
        timer: window.setTimeout(() => {
          this.pendingAreqs.delete(entry);
          reject(new Error(`Timeout waiting for AREQ sub=${subsystem} cmd=0x${cmd1.toString(16)}`));
        }, timeoutMs),
      };
      this.pendingAreqs.add(entry);
    });
  }

  private handleIncoming(chunk: Uint8Array): void {
    const { frames, garbage } = this.parser.push(chunk);
    if (garbage.length > 0) {
      const ascii = Array.from(garbage, (b) =>
        b >= 32 && b < 127 ? String.fromCharCode(b) : '.',
      ).join('');
      this.log('RX', `RAW garbage (${garbage.length}B) "${ascii}"`, bytesToHex(garbage));
    }
    for (const frame of frames) {
      const summary = describeZnpFrame(frame);
      this.log('RX', summary, bytesToHex(frame.raw));
      this.emitFrame('RX', frame.raw, summary);

      if (
        this.pending &&
        frame.type === ZnpType.SRSP &&
        frame.subsystem === this.pending.subsystem &&
        frame.cmd1 === this.pending.cmd1
      ) {
        const req = this.pending;
        this.pending = null;
        window.clearTimeout(req.timer);
        req.resolve(frame);
        continue;
      }

      if (frame.type === ZnpType.AREQ) {
        for (const waiter of Array.from(this.pendingAreqs)) {
          if (
            waiter.subsystem === frame.subsystem &&
            waiter.cmd1 === frame.cmd1 &&
            waiter.predicate(frame)
          ) {
            this.pendingAreqs.delete(waiter);
            window.clearTimeout(waiter.timer);
            waiter.resolve(frame);
          }
        }
        this.handleUnsolicitedAreq(frame);
      }
    }
  }

  private handleUnsolicitedAreq(frame: ZnpFrame): void {
    if (frame.subsystem === ZnpSubsystem.AF && frame.cmd1 === 0x81 && frame.data.length >= 18) {
      // AF_INCOMING_MSG — decode ZCL Report Attributes (0x0A) and Read Attributes Response (0x01)
      const clusterId = readU16LE(frame.data, 2);
      const shortAddr = readU16LE(frame.data, 4);
      const endpoint = frame.data[6];
      const lqi = frame.data[9];
      const msgLen = frame.data[16];
      const zclPayload = frame.data.slice(17, 17 + msgLen);
      const zcl = decodeZclFrame(zclPayload);
      if (zcl && zcl.frameType === 0 && (zcl.commandId === 0x0a || zcl.commandId === 0x01)) {
        const items =
          zcl.commandId === 0x0a
            ? decodeZclReportAttributes(zcl.payload)
            : decodeZclReadAttributesResponse(zcl.payload);
        const source = zcl.commandId === 0x0a ? 'report' : 'read';
        const ts = Date.now();
        for (const item of items) {
          if (item.status !== 0 || item.value === undefined) continue;
          const ev: AttributeReportEvent = {
            timestamp: ts,
            shortAddr,
            endpoint,
            clusterId,
            attrId: item.attrId,
            dataType: item.dataType,
            value: item.value,
            lqi,
            source,
          };
          for (const cb of this.attrCbs) cb(ev);
        }
      }
      return;
    }

    if (frame.subsystem === ZnpSubsystem.ZDO) {
      if (frame.cmd1 === 0xc1 && frame.data.length >= 12) {
        // ZDO_END_DEVICE_ANNCE_IND
        const shortAddr = readU16LE(frame.data, 2);
        const ieee = formatIeeeLE(frame.data.slice(4, 12));
        this.log('INFO', `Device announced: ${ieee} (${formatHex16(shortAddr)})`);
        for (const cb of this.joinedCbs) cb({ ieee, shortAddr });
      } else if (frame.cmd1 === 0xca && frame.data.length >= 10) {
        // ZDO_TC_DEV_IND
        const shortAddr = readU16LE(frame.data, 0);
        const ieee = formatIeeeLE(frame.data.slice(2, 10));
        this.log('INFO', `Device joined (Trust Center): ${ieee} (${formatHex16(shortAddr)})`);
        for (const cb of this.joinedCbs) cb({ ieee, shortAddr });
      } else if (frame.cmd1 === 0xc9 && frame.data.length >= 10) {
        // ZDO_LEAVE_IND
        const shortAddr = readU16LE(frame.data, 0);
        const ieee = formatIeeeLE(frame.data.slice(2, 10));
        this.log('INFO', `Device left: ${ieee} (${formatHex16(shortAddr)})`);
        for (const cb of this.leftCbs) cb({ ieee, shortAddr });
      }
    }
  }

  private rejectAll(err: Error): void {
    if (this.pending) {
      const req = this.pending;
      this.pending = null;
      window.clearTimeout(req.timer);
      req.reject(err);
    }
    for (const waiter of Array.from(this.pendingAreqs)) {
      this.pendingAreqs.delete(waiter);
      window.clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }
}
