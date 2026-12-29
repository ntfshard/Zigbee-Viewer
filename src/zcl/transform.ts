import type { AttributeDef } from './definitions';

export interface TransformedValue {
  numeric: number | null;
  display: string;
}

export function applyAttributeTransform(
  raw: string | number | boolean | Uint8Array,
  def?: AttributeDef,
): TransformedValue {
  if (raw instanceof Uint8Array) {
    const hex = Array.from(raw, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    return { numeric: null, display: hex || '(empty)' };
  }

  if (typeof raw === 'boolean') {
    const val = def?.transform?.invert ? !raw : raw;
    return { numeric: val ? 1 : 0, display: val ? 'ON' : 'OFF' };
  }

  if (typeof raw === 'string') {
    return { numeric: null, display: raw };
  }

  let n = raw;
  const t = def?.transform;
  if (t?.bitmask !== undefined) n = n & t.bitmask;
  if (t?.scale !== undefined) n = n * t.scale;
  if (t?.offset !== undefined) n = n + t.offset;

  if (t?.enumMap && String(raw) in t.enumMap) {
    return { numeric: n, display: t.enumMap[String(raw)] };
  }

  const formatted =
    t?.precision !== undefined
      ? n.toFixed(t.precision)
      : Number.isInteger(n)
        ? String(n)
        : n.toFixed(2);

  return { numeric: n, display: formatted };
}

export function zclTypeNameToId(typeName: string): number | null {
  const map: Record<string, number> = {
    bool: 0x10,
    bitmap8: 0x18,
    bitmap16: 0x19,
    uint8: 0x20,
    uint16: 0x21,
    uint24: 0x22,
    uint32: 0x23,
    int8: 0x28,
    int16: 0x29,
    int32: 0x2b,
    enum8: 0x30,
    enum16: 0x31,
    single: 0x39,
    charStr: 0x42,
  };
  return map[typeName] ?? null;
}
