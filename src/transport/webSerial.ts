import { bytesToHex } from './hex';

export type BytesHandler = (bytes: Uint8Array) => void;
export type ErrorHandler = (err: Error) => void;

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export class WebSerialTransport {
  private port: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private readLoopPromise: Promise<void> | null = null;
  private closing = false;
  private onDataCbs = new Set<BytesHandler>();
  private onErrorCbs = new Set<ErrorHandler>();

  get isOpen(): boolean {
    return this.port !== null;
  }

  onData(cb: BytesHandler): () => void {
    this.onDataCbs.add(cb);
    return () => this.onDataCbs.delete(cb);
  }

  onError(cb: ErrorHandler): () => void {
    this.onErrorCbs.add(cb);
    return () => this.onErrorCbs.delete(cb);
  }

  async open(port: SerialPort, baudRate: number): Promise<void> {
    if (this.port) {
      await this.close();
    }
    this.closing = false;
    await port.open({
      baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      flowControl: 'none',
    });
    // Ensure DTR/RTS are deasserted so auto-reset circuits don't hold the MCU in reset.
    try {
      await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    } catch {
      // Ignore if driver does not support setSignals
    }
    this.port = port;
    if (port.writable) {
      this.writer = port.writable.getWriter();
    }
    if (port.readable) {
      this.reader = port.readable.getReader();
      this.readLoopPromise = this.readLoop();
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.writer) {
      throw new Error('Serial port is not writable');
    }
    await this.writer.write(bytes);
  }

  async close(): Promise<void> {
    this.closing = true;
    try {
      if (this.reader) {
        await this.reader.cancel();
      }
    } catch {
      // Ignore cancel errors while closing
    }
    if (this.readLoopPromise) {
      await this.readLoopPromise.catch(() => undefined);
      this.readLoopPromise = null;
    }
    try {
      this.reader?.releaseLock();
    } catch {
      // Ignore
    }
    this.reader = null;

    try {
      this.writer?.releaseLock();
    } catch {
      // Ignore
    }
    this.writer = null;

    try {
      await this.port?.close();
    } catch {
      // Ignore
    }
    this.port = null;
  }

  private async readLoop(): Promise<void> {
    while (this.reader && !this.closing) {
      try {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length > 0) {
          for (const cb of this.onDataCbs) {
            cb(value);
          }
        }
      } catch (err) {
        if (!this.closing) {
          const error = err instanceof Error ? err : new Error(String(err));
          for (const cb of this.onErrorCbs) {
            cb(error);
          }
        }
        break;
      }
    }
  }

  static describePort(port: SerialPort): string {
    const info = port.getInfo();
    if (info.usbVendorId !== undefined && info.usbProductId !== undefined) {
      const vid = info.usbVendorId.toString(16).padStart(4, '0').toUpperCase();
      const pid = info.usbProductId.toString(16).padStart(4, '0').toUpperCase();
      return `USB ${vid}:${pid}`;
    }
    return 'Serial Port';
  }
}

export { bytesToHex };
