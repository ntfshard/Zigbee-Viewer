import type { EndpointDescriptor } from '../adapters/types';

export interface DeviceRecord {
  ieee: string;
  shortAddr: string;
  alias?: string;
  manufacturerName?: string;
  modelId?: string;
  swBuildId?: string;
  endpoints?: EndpointDescriptor[];
  lqi?: number;
  lastSeen: number;
  interviewed: boolean;
}

export interface HistorySample {
  key: string; // `${ieee}|${endpoint}|${cluster}|${attribute}`
  timestamp: number;
  value: number | string | boolean;
  rawHex?: string;
}

export interface DefinitionOverride {
  id: string; // e.g. `device:IKEA of Sweden:VINDSTYRKA` or `cluster:0x0402`
  json: string;
  updatedAt: number;
}

const DB_NAME = 'zigbee-viewer';
const DB_VERSION = 1;

export class ViewerDB {
  private dbPromise: Promise<IDBDatabase>;

  constructor() {
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('devices')) {
          db.createObjectStore('devices', { keyPath: 'ieee' });
        }
        if (!db.objectStoreNames.contains('history')) {
          const hist = db.createObjectStore('history', { autoIncrement: true });
          hist.createIndex('byKey', 'key', { unique: false });
          hist.createIndex('byTimestamp', 'timestamp', { unique: false });
        }
        if (!db.objectStoreNames.contains('definitions')) {
          db.createObjectStore('definitions', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
  }

  async getAllDefinitions(): Promise<DefinitionOverride[]> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('definitions', 'readonly');
      const req = tx.objectStore('definitions').getAll();
      req.onsuccess = () => resolve(req.result as DefinitionOverride[]);
      req.onerror = () => reject(req.error);
    });
  }

  async getAllDevices(): Promise<DeviceRecord[]> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('devices', 'readonly');
      const req = tx.objectStore('devices').getAll();
      req.onsuccess = () => resolve(req.result as DeviceRecord[]);
      req.onerror = () => reject(req.error);
    });
  }

  async putDevice(record: DeviceRecord): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('devices', 'readwrite');
      tx.objectStore('devices').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteDevice(ieee: string): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('devices', 'readwrite');
      tx.objectStore('devices').delete(ieee);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async putDefinition(record: DefinitionOverride): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('definitions', 'readwrite');
      tx.objectStore('definitions').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteDefinition(id: string): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('definitions', 'readwrite');
      tx.objectStore('definitions').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async addHistory(sample: HistorySample): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('history', 'readwrite');
      tx.objectStore('history').add(sample);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getHistory(key: string, limit = 200): Promise<HistorySample[]> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('history', 'readonly');
      const idx = tx.objectStore('history').index('byKey');
      const req = idx.getAll(IDBKeyRange.only(key));
      req.onsuccess = () => {
        const all = (req.result as HistorySample[]).sort((a, b) => a.timestamp - b.timestamp);
        resolve(all.length > limit ? all.slice(all.length - limit) : all);
      };
      req.onerror = () => reject(req.error);
    });
  }
}
