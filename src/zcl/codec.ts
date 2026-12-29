export interface ZclAttributeReadResult {
  attrId: number;
  status: number;
  dataType?: number;
  value?: string | number | boolean | Uint8Array;
}

export interface ZclFrame {
  frameType: number; // 0 = global, 1 = cluster-specific
  manufacturerSpecific: boolean;
  direction: number; // 0 = client->server, 1 = server->client
  disableDefaultResponse: boolean;
  manufacturerCode?: number;
  seq: number;
  commandId: number;
  payload: Uint8Array;
}

export function encodeZclReadAttributes(seq: number, attrIds: number[]): Uint8Array {
  const buf = new Uint8Array(3 + attrIds.length * 2);
  buf[0] = 0x00; // Global, client->server, default response enabled
  buf[1] = seq & 0xff;
  buf[2] = 0x00; // Read Attributes
  attrIds.forEach((id, i) => {
    buf[3 + i * 2] = id & 0xff;
    buf[4 + i * 2] = (id >> 8) & 0xff;
  });
  return buf;
}

export function decodeZclFrame(data: Uint8Array): ZclFrame | null {
  if (data.length < 3) return null;
  const fc = data[0];
  const frameType = fc & 0x03;
  const manufacturerSpecific = (fc & 0x04) !== 0;
  const direction = (fc >> 3) & 0x01;
  const disableDefaultResponse = (fc & 0x10) !== 0;

  let offset = 1;
  let manufacturerCode: number | undefined;
  if (manufacturerSpecific) {
    if (data.length < 5) return null;
    manufacturerCode = data[offset] | (data[offset + 1] << 8);
    offset += 2;
  }

  const seq = data[offset++];
  const commandId = data[offset++];
  const payload = data.slice(offset);

  return {
    frameType,
    manufacturerSpecific,
    direction,
    disableDefaultResponse,
    manufacturerCode,
    seq,
    commandId,
    payload,
  };
}

export function decodeZclDataValue(
  payload: Uint8Array,
  offset: number,
  dataType: number,
): { value: string | number | boolean | Uint8Array; nextOffset: number } | null {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

  switch (dataType) {
    case 0x10: // boolean
      if (offset + 1 > payload.length) return null;
      return { value: payload[offset] !== 0, nextOffset: offset + 1 };
    case 0x18: // bitmap8
    case 0x20: // uint8
    case 0x30: // enum8
      if (offset + 1 > payload.length) return null;
      return { value: payload[offset], nextOffset: offset + 1 };
    case 0x19: // bitmap16
    case 0x21: // uint16
    case 0x31: // enum16
      if (offset + 2 > payload.length) return null;
      return { value: view.getUint16(offset, true), nextOffset: offset + 2 };
    case 0x22: // uint24
      if (offset + 3 > payload.length) return null;
      return {
        value: payload[offset] | (payload[offset + 1] << 8) | (payload[offset + 2] << 16),
        nextOffset: offset + 3,
      };
    case 0x23: // uint32
      if (offset + 4 > payload.length) return null;
      return { value: view.getUint32(offset, true), nextOffset: offset + 4 };
    case 0x28: // int8
      if (offset + 1 > payload.length) return null;
      return { value: view.getInt8(offset), nextOffset: offset + 1 };
    case 0x29: // int16
      if (offset + 2 > payload.length) return null;
      return { value: view.getInt16(offset, true), nextOffset: offset + 2 };
    case 0x2b: // int32
      if (offset + 4 > payload.length) return null;
      return { value: view.getInt32(offset, true), nextOffset: offset + 4 };
    case 0x39: // single precision float
      if (offset + 4 > payload.length) return null;
      return { value: view.getFloat32(offset, true), nextOffset: offset + 4 };
    case 0x42: { // char string (1-byte length prefix)
      if (offset + 1 > payload.length) return null;
      const len = payload[offset];
      if (len === 0xff) return { value: '', nextOffset: offset + 1 };
      if (offset + 1 + len > payload.length) return null;
      const str = new TextDecoder().decode(payload.slice(offset + 1, offset + 1 + len));
      return { value: str.trim(), nextOffset: offset + 1 + len };
    }
    default:
      return { value: payload.slice(offset), nextOffset: payload.length };
  }
}

export function decodeZclReportAttributes(payload: Uint8Array): ZclAttributeReadResult[] {
  const results: ZclAttributeReadResult[] = [];
  let offset = 0;

  while (offset + 3 <= payload.length) {
    const attrId = payload[offset] | (payload[offset + 1] << 8);
    offset += 2;
    const dataType = payload[offset++];
    const decoded = decodeZclDataValue(payload, offset, dataType);
    if (!decoded) break;
    results.push({ attrId, status: 0, dataType, value: decoded.value });
    offset = decoded.nextOffset;
  }

  return results;
}

export function encodeZclConfigureReporting(
  seq: number,
  attrId: number,
  dataType: number,
  minInterval: number,
  maxInterval: number,
): Uint8Array {
  // Global frame: dir=0 (send reports), attrId (2 LE), dataType (1), minInt (2 LE), maxInt (2 LE)
  // For analog types, include reportable change=0 (matching size); for simplicity omit for non-numeric.
  const changeSize =
    dataType === 0x20 || dataType === 0x28
      ? 1
      : dataType === 0x21 || dataType === 0x29
        ? 2
        : dataType === 0x23 || dataType === 0x2b || dataType === 0x39
          ? 4
          : 0;
  const buf = new Uint8Array(11 + changeSize);
  buf[0] = 0x00;
  buf[1] = seq & 0xff;
  buf[2] = 0x06; // Configure Reporting
  buf[3] = 0x00; // direction: attribute reported
  buf[4] = attrId & 0xff;
  buf[5] = (attrId >> 8) & 0xff;
  buf[6] = dataType & 0xff;
  buf[7] = minInterval & 0xff;
  buf[8] = (minInterval >> 8) & 0xff;
  buf[9] = maxInterval & 0xff;
  buf[10] = (maxInterval >> 8) & 0xff;
  // reportableChange left as 0 bytes (reports on any change within min/max interval)
  return buf;
}

export function zclDataTypeName(dataType: number | undefined): string {
  if (dataType === undefined) return 'unknown';
  const names: Record<number, string> = {
    0x10: 'bool',
    0x18: 'bitmap8',
    0x19: 'bitmap16',
    0x20: 'uint8',
    0x21: 'uint16',
    0x22: 'uint24',
    0x23: 'uint32',
    0x28: 'int8',
    0x29: 'int16',
    0x2b: 'int32',
    0x30: 'enum8',
    0x31: 'enum16',
    0x39: 'single',
    0x42: 'charStr',
  };
  return names[dataType] ?? `0x${dataType.toString(16).toUpperCase()}`;
}

export function decodeZclReadAttributesResponse(payload: Uint8Array): ZclAttributeReadResult[] {
  const results: ZclAttributeReadResult[] = [];
  let offset = 0;

  while (offset + 3 <= payload.length) {
    const attrId = payload[offset] | (payload[offset + 1] << 8);
    const status = payload[offset + 2];
    offset += 3;

    if (status !== 0) {
      results.push({ attrId, status });
      continue;
    }
    if (offset >= payload.length) break;
    const dataType = payload[offset++];
    const decoded = decodeZclDataValue(payload, offset, dataType);
    if (!decoded) break;
    results.push({ attrId, status, dataType, value: decoded.value });
    offset = decoded.nextOffset;
  }

  return results;
}
