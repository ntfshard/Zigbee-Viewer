export const ZNP_SOF = 0xfe;

export const enum ZnpType {
  POLL = 0,
  SREQ = 1,
  AREQ = 2,
  SRSP = 3,
}

export const enum ZnpSubsystem {
  SYS = 1,
  AF = 4,
  ZDO = 5,
  SAPI = 6,
  UTIL = 7,
  APP_CNF = 15,
}

export interface ZnpFrame {
  type: number;
  subsystem: number;
  cmd0: number;
  cmd1: number;
  data: Uint8Array;
  raw: Uint8Array;
}

export function computeFcs(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let fcs = 0;
  for (let i = start; i < end; i++) {
    fcs ^= bytes[i];
  }
  return fcs & 0xff;
}

export function encodeZnpFrame(
  type: ZnpType,
  subsystem: ZnpSubsystem,
  cmd1: number,
  data: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (data.length > 250) {
    throw new Error(`ZNP payload too large: ${data.length} bytes`);
  }
  const cmd0 = ((type & 0x07) << 5) | (subsystem & 0x1f);
  const frame = new Uint8Array(5 + data.length);
  frame[0] = ZNP_SOF;
  frame[1] = data.length;
  frame[2] = cmd0;
  frame[3] = cmd1 & 0xff;
  frame.set(data, 4);
  frame[4 + data.length] = computeFcs(frame, 1, 4 + data.length);
  return frame;
}

export class ZnpFrameParser {
  private buffer: number[] = [];

  push(chunk: Uint8Array): { frames: ZnpFrame[]; garbage: Uint8Array } {
    for (let i = 0; i < chunk.length; i++) {
      this.buffer.push(chunk[i]);
    }
    const frames: ZnpFrame[] = [];
    const garbageBytes: number[] = [];

    while (this.buffer.length > 0) {
      const sofIdx = this.buffer.indexOf(ZNP_SOF);
      if (sofIdx === -1) {
        garbageBytes.push(...this.buffer);
        this.buffer = [];
        break;
      }
      if (sofIdx > 0) {
        garbageBytes.push(...this.buffer.slice(0, sofIdx));
        this.buffer.splice(0, sofIdx);
      }
      if (this.buffer.length < 5) break;

      const len = this.buffer[1];
      const totalLen = 5 + len;
      if (this.buffer.length < totalLen) break;

      const raw = Uint8Array.from(this.buffer.slice(0, totalLen));
      const expectedFcs = computeFcs(raw, 1, 4 + len);
      const actualFcs = raw[4 + len];

      if (expectedFcs !== actualFcs) {
        // Bad checksum — skip this SOF and resync
        garbageBytes.push(this.buffer.shift()!);
        continue;
      }

      this.buffer.splice(0, totalLen);
      const cmd0 = raw[2];
      const cmd1 = raw[3];
      frames.push({
        type: (cmd0 >> 5) & 0x07,
        subsystem: cmd0 & 0x1f,
        cmd0,
        cmd1,
        data: raw.slice(4, 4 + len),
        raw,
      });
    }

    return { frames, garbage: Uint8Array.from(garbageBytes) };
  }

  reset(): void {
    this.buffer = [];
  }
}

const ZNP_CMD_DESCRIPTIONS: Record<string, string> = {
  '1:0x01': 'SYS_PING — check dongle alive',
  '1:0x02': 'SYS_VERSION — firmware version',
  '1:0x08': 'SYS_OSAL_NV_READ — read config/key from NVRAM',
  '1:0x09': 'SYS_OSAL_NV_WRITE — write config/key to NVRAM',
  '1:0x80': 'SYS_RESET_IND — coordinator booted/reset',
  '4:0x00': 'AF_REGISTER — register coordinator endpoint',
  '4:0x01': 'AF_DATA_REQUEST — send ZCL command to device',
  '4:0x80': 'AF_DATA_CONFIRM — device delivery ACK',
  '4:0x81': 'AF_INCOMING_MSG — received ZCL message',
  '5:0x04': 'ZDO_SIMPLE_DESC_REQ — ask endpoint for clusters',
  '5:0x05': 'ZDO_ACTIVE_EP_REQ — ask device for endpoints',
  '5:0x21': 'ZDO_BIND_REQ — subscribe to cluster reports',
  '5:0x36': 'ZDO_MGMT_PERMIT_JOIN_REQ — open/close pairing',
  '5:0x50': 'ZDO_EXT_NWK_INFO — read channel/PAN ID',
  '5:0x84': 'ZDO_SIMPLE_DESC_RSP — endpoint clusters reply',
  '5:0x85': 'ZDO_ACTIVE_EP_RSP — device endpoints reply',
  '5:0xA1': 'ZDO_BIND_RSP — bind subscription reply',
  '5:0xC0': 'ZDO_STATE_CHANGE_IND — coordinator state changed',
  '5:0xC1': 'ZDO_END_DEVICE_ANNCE_IND — device joined/announced',
  '5:0xC4': 'ZDO_SRC_RTG_IND — source routing path',
  '5:0xC9': 'ZDO_LEAVE_IND — device left network',
  '5:0xCA': 'ZDO_TC_DEV_IND — trust center new join',
  '7:0x00': 'UTIL_GET_DEVICE_INFO — coordinator IEEE/state',
  '15:0x05': 'APP_CNF_BDB_START_COMMISSIONING — form/open network',
  '15:0x08': 'APP_CNF_BDB_SET_CHANNEL — set Zigbee channel mask',
};

export function describeZnpCmd(type: number, subsystem: number, cmd1: number, dataLen: number): string {
  const typeNames: Record<number, string> = {
    0: 'POLL',
    1: 'SREQ',
    2: 'AREQ',
    3: 'SRSP',
  };
  const subNames: Record<number, string> = {
    1: 'SYS',
    4: 'AF',
    5: 'ZDO',
    6: 'SAPI',
    7: 'UTIL',
    15: 'APP_CNF',
  };
  const t = typeNames[type] ?? `T${type}`;
  const s = subNames[subsystem] ?? `S${subsystem}`;
  const c1 = '0x' + cmd1.toString(16).padStart(2, '0').toUpperCase();
  const desc = ZNP_CMD_DESCRIPTIONS[`${subsystem}:${c1}`];
  return desc ? `${t} ${s}:${c1} (${dataLen}B) · ${desc}` : `${t} ${s}:${c1} (${dataLen}B)`;
}

export function describeZnpFrame(frame: ZnpFrame): string {
  return describeZnpCmd(frame.type, frame.subsystem, frame.cmd1, frame.data.length);
}
