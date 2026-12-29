export interface AttributeTransform {
  scale?: number;
  offset?: number;
  precision?: number;
  invert?: boolean;
  bitmask?: number;
  enumMap?: Record<string, string>;
}

export interface AttributeDef {
  name: string;
  label?: string;
  type: string;
  unit?: string;
  widget?: 'value' | 'chart' | 'raw';
  transform?: AttributeTransform;
}

export interface ClusterDef {
  name?: string;
  label?: string;
  bind?: boolean;
  attributes: Record<string, AttributeDef>;
}

export interface ClusterFile {
  schemaVersion: number;
  clusters: Record<string, ClusterDef>;
}

export interface DeviceProfile {
  schemaVersion: number;
  match: {
    manufacturerName?: string;
    modelId: string;
  };
  name: string;
  endpoints: Record<string, { clusters: Record<string, ClusterDef> }>;
}

export interface DefinitionsIndex {
  generatedAt: string;
  clusters: string[];
  devices: string[];
}

export interface LoadedDefinitions {
  index: DefinitionsIndex | null;
  clusters: Record<string, ClusterDef>;
  devices: DeviceProfile[];
}

export async function loadBundledDefinitions(): Promise<LoadedDefinitions> {
  const result: LoadedDefinitions = {
    index: null,
    clusters: {},
    devices: [],
  };

  try {
    const res = await fetch('./definitions/index.json');
    if (!res.ok) return result;
    const index = (await res.json()) as DefinitionsIndex;
    result.index = index;

    for (const rel of index.clusters) {
      const cr = await fetch(`./definitions/${rel}`);
      if (!cr.ok) continue;
      const cf = (await cr.json()) as ClusterFile;
      Object.assign(result.clusters, cf.clusters);
    }

    for (const rel of index.devices) {
      const dr = await fetch(`./definitions/${rel}`);
      if (!dr.ok) continue;
      const dp = (await dr.json()) as DeviceProfile;
      result.devices.push(dp);
    }
  } catch (err) {
    console.warn('Failed to load bundled definitions:', err);
  }

  return result;
}
