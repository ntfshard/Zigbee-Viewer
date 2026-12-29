import type { CoordinatorAdapter } from './types';
import { ZnpAdapter } from './znp/adapter';

export interface AdapterDescriptor {
  id: string;
  name: string;
  defaultBaudRate: number;
  create: () => CoordinatorAdapter;
}

/**
 * Add future coordinator protocols (EZSP, deCONZ, etc.) here.
 */
export const ADAPTERS: AdapterDescriptor[] = [
  {
    id: 'znp',
    name: 'TI Z-Stack (ZNP / CC2652P)',
    defaultBaudRate: 115200,
    create: () => new ZnpAdapter(),
  },
];
