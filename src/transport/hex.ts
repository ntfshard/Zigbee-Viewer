export function bytesToHex(bytes: Uint8Array, sep = ' '): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(sep);
}

export function formatIeeeLE(bytes: Uint8Array): string {
  // Zigbee IEEE addresses arrive little-endian on the wire; display big-endian 0x...
  const rev = Array.from(bytes).reverse();
  return '0x' + rev.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

export function formatHex16(val: number): string {
  return '0x' + (val & 0xffff).toString(16).padStart(4, '0').toUpperCase();
}

export function parseIeeeToLE(ieee: string): Uint8Array {
  const clean = ieee.replace(/^0x/i, '').padStart(16, '0');
  const bytes = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    bytes[7 - i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function readU16LE(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8);
}

export function readU32LE(data: Uint8Array, offset: number): number {
  return (
    (data[offset] |
      (data[offset + 1] << 8) |
      (data[offset + 2] << 16) |
      (data[offset + 3] << 24)) >>> 0
  );
}
