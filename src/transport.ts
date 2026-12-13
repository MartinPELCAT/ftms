/**
 * Transport abstraction. Device classes only talk to these interfaces, so the
 * same code drives Web Bluetooth (browser), noble (Node) and the simulator.
 */

export interface CharacteristicProperties {
  read: boolean;
  write: boolean;
  writeWithoutResponse: boolean;
  notify: boolean;
  indicate: boolean;
}

export interface GattCharacteristic {
  /** Canonical 128-bit lowercase UUID. */
  readonly uuid: string;
  readonly properties: CharacteristicProperties;
  read(): Promise<DataView>;
  write(data: Uint8Array, options?: { withResponse?: boolean }): Promise<void>;
  /** Enables notifications or indications. Resolves with an unsubscribe function. */
  subscribe(listener: (data: DataView) => void): Promise<() => Promise<void>>;
}

export interface GattService {
  readonly uuid: string;
  getCharacteristic(uuid: string): Promise<GattCharacteristic | undefined>;
  getCharacteristics(): Promise<GattCharacteristic[]>;
}

export interface BleDevice {
  readonly id: string;
  readonly name: string | undefined;
  readonly connected: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getService(uuid: string): Promise<GattService | undefined>;
  getServices(): Promise<GattService[]>;
  /** Registers a disconnect listener. Returns an unregister function. */
  onDisconnect(listener: () => void): () => void;
}

export interface RequestDeviceOptions {
  /** Services the device must advertise (any of them). Canonical or short UUIDs. */
  services: string[];
  /** Additional services that will be accessed once connected (Web Bluetooth needs these declared up front). */
  optionalServices?: string[];
  /** Advertised name prefix filter. */
  namePrefix?: string;
  /** Connect to this exact device id (noble peripheral id). Ignored by Web Bluetooth. */
  deviceId?: string;
  /** Scan timeout for transports that scan (noble). Default 30 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BleAdapter {
  readonly kind: "web-bluetooth" | "noble" | "simulator";
  isAvailable(): Promise<boolean>;
  /** Web Bluetooth: must be called from a user gesture. */
  requestDevice(options: RequestDeviceOptions): Promise<BleDevice>;
}

export class BleError extends Error {
  override name = "BleError";
}

export class TransportUnavailableError extends BleError {
  override name = "TransportUnavailableError";
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BleError(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
