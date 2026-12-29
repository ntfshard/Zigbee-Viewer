export type SerialLogDirection = 'TX' | 'RX' | 'INFO' | 'ERR';

export interface SerialLogEntry {
  timestamp: number;
  direction: SerialLogDirection;
  message: string;
  hex?: string;
}

export interface NetworkInfo {
  firmwareVersion: string;
  productId: number;
  transportRev: number;
  coordinatorIeee: string;
  shortAddr: string;
  deviceType: string;
  deviceState: string;
  channel: number | null;
  panId: string | null;
  extendedPanId: string | null;
  networkKey: string | null;
  networkKeySource: string | null;
  assocDeviceCount: number;
}

export interface EndpointDescriptor {
  endpoint: number;
  profileId: number;
  deviceId: number;
  inClusters: number[];
  outClusters: number[];
}

export interface DeviceJoinedEvent {
  ieee: string;
  shortAddr: number;
  lqi?: number;
}

export interface DeviceLeftEvent {
  ieee: string;
  shortAddr: number;
}

export interface AttributeReportEvent {
  timestamp: number;
  shortAddr: number;
  endpoint: number;
  clusterId: number;
  attrId: number;
  dataType?: number;
  value: string | number | boolean | Uint8Array;
  lqi?: number;
  source: 'report' | 'read';
}

export interface DeviceInterviewResult {
  ieee: string;
  shortAddr: number;
  endpoints: EndpointDescriptor[];
  manufacturerName?: string;
  modelId?: string;
  swBuildId?: string;
  lqi?: number;
}

export interface RawFrameEvent {
  timestamp: number;
  direction: 'TX' | 'RX';
  bytes: Uint8Array;
  summary: string;
}

export interface CoordinatorAdapter {
  readonly id: string;
  readonly name: string;
  readonly defaultBaudRate: number;
  connect(port: SerialPort, baudRate: number): Promise<NetworkInfo>;
  disconnect(): Promise<void>;
  refreshNetworkInfo(): Promise<NetworkInfo>;
  setNetworkKey(hexKey: string): Promise<NetworkInfo>;
  formNetwork(): Promise<NetworkInfo>;
  setPermitJoin(durationSeconds: number): Promise<void>;
  interviewDevice(ieee: string, shortAddr: number): Promise<DeviceInterviewResult>;
  readAttributes(shortAddr: number, endpoint: number, clusterId: number, attrIds: number[]): Promise<void>;
  bindCluster(srcIeee: string, srcShort: number, srcEp: number, clusterId: number, dstIeee: string, dstEp?: number): Promise<boolean>;
  configureReporting(shortAddr: number, endpoint: number, clusterId: number, attrId: number, dataType: number, minInterval?: number, maxInterval?: number): Promise<void>;
  onLog(cb: (entry: SerialLogEntry) => void): () => void;
  onFrame(cb: (frame: RawFrameEvent) => void): () => void;
  onDeviceJoined(cb: (ev: DeviceJoinedEvent) => void): () => void;
  onDeviceLeft(cb: (ev: DeviceLeftEvent) => void): () => void;
  onAttributeReport(cb: (ev: AttributeReportEvent) => void): () => void;
}
