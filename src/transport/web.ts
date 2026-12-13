/**
 * Web Bluetooth transport (Chromium-based browsers: Chrome, Edge, Opera, Android Chrome).
 * Requires a secure context (https:// or http://localhost) and a user gesture for requestDevice().
 */
import {
  BleError,
  TransportUnavailableError,
  type BleAdapter,
  type BleDevice,
  type CharacteristicProperties,
  type GattCharacteristic,
  type GattService,
  type RequestDeviceOptions,
} from "../transport.ts";
import { normalizeUuid } from "../uuids.ts";

/** Serialises GATT operations: Chromium rejects concurrent operations with "GATT operation already in progress". */
class OperationQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.tail.then(op, op);
    this.tail = next.catch(() => {});
    return next;
  }
}

function getBluetooth(): Bluetooth | undefined {
  return typeof navigator !== "undefined" && "bluetooth" in navigator ? navigator.bluetooth : undefined;
}

export class WebBluetoothAdapter implements BleAdapter {
  readonly kind = "web-bluetooth" as const;

  /** API present in this browser (says nothing about an adapter being plugged in). */
  static isSupported(): boolean {
    return getBluetooth() !== undefined && (typeof isSecureContext === "undefined" || isSecureContext);
  }

  async isAvailable(): Promise<boolean> {
    const bt = getBluetooth();
    if (!bt || !WebBluetoothAdapter.isSupported()) return false;
    try {
      return typeof bt.getAvailability === "function" ? await bt.getAvailability() : true;
    } catch {
      return false;
    }
  }

  async requestDevice(options: RequestDeviceOptions): Promise<BleDevice> {
    const bt = getBluetooth();
    if (!bt) {
      throw new TransportUnavailableError(
        "Web Bluetooth is not available. Use a Chromium-based browser over https:// or localhost.",
      );
    }
    const services = options.services.map((s) => normalizeUuid(s));
    const filters: BluetoothLEScanFilter[] = services.map((service) => ({
      services: [service],
      ...(options.namePrefix ? { namePrefix: options.namePrefix } : {}),
    }));
    const device = await bt.requestDevice({
      filters,
      optionalServices: [...services, ...(options.optionalServices ?? []).map((s) => normalizeUuid(s))],
    });
    return new WebBleDevice(device);
  }

  /**
   * Devices the user already granted to this origin. Lets the app reconnect without a picker.
   * Chromium only, and behind chrome://flags/#enable-web-bluetooth-new-permissions-backend on some versions.
   */
  async getPermittedDevices(): Promise<BleDevice[]> {
    const bt = getBluetooth();
    if (!bt || typeof bt.getDevices !== "function") return [];
    return (await bt.getDevices()).map((d) => new WebBleDevice(d));
  }
}

class WebBleDevice implements BleDevice {
  private readonly ops = new OperationQueue();
  private readonly native: BluetoothDevice;
  private readonly services = new Map<string, WebGattService | undefined>();

  constructor(native: BluetoothDevice) {
    this.native = native;
    native.addEventListener("gattserverdisconnected", () => this.services.clear());
  }

  get id(): string {
    return this.native.id;
  }

  get name(): string | undefined {
    return this.native.name ?? undefined;
  }

  get connected(): boolean {
    return this.native.gatt?.connected ?? false;
  }

  private get gatt(): BluetoothRemoteGATTServer {
    if (!this.native.gatt) throw new BleError("Device has no GATT server");
    return this.native.gatt;
  }

  async connect(): Promise<void> {
    // The first connect regularly fails on Windows/Android with "GATT operation failed for unknown reason".
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.gatt.connect();
        return;
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
    throw new BleError(`Could not connect to ${this.name ?? this.id}: ${String(lastError)}`);
  }

  async disconnect(): Promise<void> {
    if (this.native.gatt?.connected) this.native.gatt.disconnect();
  }

  async getService(uuid: string): Promise<GattService | undefined> {
    const key = normalizeUuid(uuid);
    if (this.services.has(key)) return this.services.get(key);
    const service = await this.ops.run(async () => {
      try {
        return new WebGattService(await this.gatt.getPrimaryService(key), this.ops);
      } catch (err) {
        if (err instanceof DOMException && err.name === "NotFoundError") return undefined;
        throw err;
      }
    });
    this.services.set(key, service);
    return service;
  }

  async getServices(): Promise<GattService[]> {
    const list = await this.ops.run(() => this.gatt.getPrimaryServices());
    return list.map((s) => new WebGattService(s, this.ops));
  }

  onDisconnect(listener: () => void): () => void {
    this.native.addEventListener("gattserverdisconnected", listener);
    return () => this.native.removeEventListener("gattserverdisconnected", listener);
  }
}

class WebGattService implements GattService {
  private readonly native: BluetoothRemoteGATTService;
  private readonly ops: OperationQueue;

  constructor(native: BluetoothRemoteGATTService, ops: OperationQueue) {
    this.native = native;
    this.ops = ops;
  }

  get uuid(): string {
    return normalizeUuid(this.native.uuid);
  }

  async getCharacteristic(uuid: string): Promise<GattCharacteristic | undefined> {
    return this.ops.run(async () => {
      try {
        return new WebGattCharacteristic(await this.native.getCharacteristic(normalizeUuid(uuid)), this.ops);
      } catch (err) {
        if (err instanceof DOMException && err.name === "NotFoundError") return undefined;
        throw err;
      }
    });
  }

  async getCharacteristics(): Promise<GattCharacteristic[]> {
    const list = await this.ops.run(() => this.native.getCharacteristics());
    return list.map((c) => new WebGattCharacteristic(c, this.ops));
  }
}

class WebGattCharacteristic implements GattCharacteristic {
  private readonly native: BluetoothRemoteGATTCharacteristic;
  private readonly ops: OperationQueue;

  constructor(native: BluetoothRemoteGATTCharacteristic, ops: OperationQueue) {
    this.native = native;
    this.ops = ops;
  }

  get uuid(): string {
    return normalizeUuid(this.native.uuid);
  }

  get properties(): CharacteristicProperties {
    const p = this.native.properties;
    return {
      read: p.read,
      write: p.write,
      writeWithoutResponse: p.writeWithoutResponse,
      notify: p.notify,
      indicate: p.indicate,
    };
  }

  async read(): Promise<DataView> {
    return this.ops.run(() => this.native.readValue());
  }

  async write(data: Uint8Array, options: { withResponse?: boolean } = {}): Promise<void> {
    const withResponse = options.withResponse ?? true;
    // Copy into a fresh ArrayBuffer: BufferSource must not be a SharedArrayBuffer view.
    const buffer = data.slice().buffer as ArrayBuffer;
    await this.ops.run(() =>
      withResponse ? this.native.writeValueWithResponse(buffer) : this.native.writeValueWithoutResponse(buffer),
    );
  }

  async subscribe(listener: (data: DataView) => void): Promise<() => Promise<void>> {
    const handler = (event: Event) => {
      const value = (event.target as BluetoothRemoteGATTCharacteristic).value;
      if (value) listener(value);
    };
    this.native.addEventListener("characteristicvaluechanged", handler);
    try {
      await this.ops.run(() => this.native.startNotifications());
    } catch (err) {
      this.native.removeEventListener("characteristicvaluechanged", handler);
      throw err;
    }
    return async () => {
      this.native.removeEventListener("characteristicvaluechanged", handler);
      await this.ops.run(() => this.native.stopNotifications()).catch(() => {});
    };
  }
}
