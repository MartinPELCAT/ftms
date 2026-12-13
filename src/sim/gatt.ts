/** In-memory GATT server primitives used by the virtual devices. */
import { toDataView } from "../bytes.ts";
import { BleError, type BleDevice, type CharacteristicProperties, type GattCharacteristic, type GattService } from "../transport.ts";
import { normalizeUuid } from "../uuids.ts";

export interface VirtualCharacteristicSpec {
  uuid: string;
  properties: Partial<CharacteristicProperties>;
  onRead?: () => Uint8Array;
  onWrite?: (data: DataView) => void;
}

export class VirtualCharacteristic implements GattCharacteristic {
  readonly uuid: string;
  readonly properties: CharacteristicProperties;
  private readonly spec: VirtualCharacteristicSpec;
  private readonly owner: VirtualDevice;
  private readonly listeners = new Set<(d: DataView) => void>();

  constructor(spec: VirtualCharacteristicSpec, owner: VirtualDevice) {
    this.spec = spec;
    this.owner = owner;
    this.uuid = normalizeUuid(spec.uuid);
    this.properties = { read: false, write: false, writeWithoutResponse: false, notify: false, indicate: false, ...spec.properties };
  }

  get subscribed(): boolean {
    return this.listeners.size > 0;
  }

  async read(): Promise<DataView> {
    this.owner.assertConnected();
    if (!this.spec.onRead) throw new BleError(`Characteristic ${this.uuid} is not readable`);
    return toDataView(this.spec.onRead());
  }

  async write(data: Uint8Array): Promise<void> {
    this.owner.assertConnected();
    if (!this.spec.onWrite) throw new BleError(`Characteristic ${this.uuid} is not writable`);
    const copy = data.slice();
    // Respond asynchronously, like a real peripheral.
    setTimeout(() => this.spec.onWrite?.(toDataView(copy)), 5);
  }

  async subscribe(listener: (data: DataView) => void): Promise<() => Promise<void>> {
    this.owner.assertConnected();
    this.listeners.add(listener);
    return async () => {
      this.listeners.delete(listener);
    };
  }

  /** Server side: push a notification/indication to subscribers. */
  notify(data: Uint8Array): void {
    if (!this.owner.connected) return;
    for (const l of this.listeners) l(toDataView(data.slice()));
  }

  clearSubscribers(): void {
    this.listeners.clear();
  }
}

export class VirtualService implements GattService {
  readonly uuid: string;
  readonly characteristics = new Map<string, VirtualCharacteristic>();

  constructor(uuid: string) {
    this.uuid = normalizeUuid(uuid);
  }

  async getCharacteristic(uuid: string): Promise<GattCharacteristic | undefined> {
    return this.characteristics.get(normalizeUuid(uuid));
  }

  async getCharacteristics(): Promise<GattCharacteristic[]> {
    return [...this.characteristics.values()];
  }
}

export abstract class VirtualDevice implements BleDevice {
  readonly id: string;
  readonly name: string;
  private isConnected = false;
  private readonly services = new Map<string, VirtualService>();
  private readonly disconnectListeners = new Set<() => void>();

  constructor(id: string, name: string) {
    this.id = id;
    this.name = name;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get advertisedServices(): string[] {
    return [...this.services.keys()];
  }

  assertConnected(): void {
    if (!this.isConnected) throw new BleError(`${this.name} is not connected`);
  }

  protected addService(uuid: string, specs: VirtualCharacteristicSpec[]): Map<string, VirtualCharacteristic> {
    const service = new VirtualService(uuid);
    for (const spec of specs) service.characteristics.set(normalizeUuid(spec.uuid), new VirtualCharacteristic(spec, this));
    this.services.set(service.uuid, service);
    return service.characteristics;
  }

  async connect(): Promise<void> {
    this.isConnected = true;
    this.onConnect();
  }

  async disconnect(): Promise<void> {
    if (!this.isConnected) return;
    this.isConnected = false;
    for (const s of this.services.values()) for (const c of s.characteristics.values()) c.clearSubscribers();
    this.onDisconnected();
    for (const l of [...this.disconnectListeners]) l();
  }

  /** Simulates the peripheral dropping the link (out of range, powered off). */
  simulateLinkLoss(): Promise<void> {
    return this.disconnect();
  }

  async getService(uuid: string): Promise<GattService | undefined> {
    this.assertConnected();
    return this.services.get(normalizeUuid(uuid));
  }

  async getServices(): Promise<GattService[]> {
    this.assertConnected();
    return [...this.services.values()];
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  protected onConnect(): void {}
  protected onDisconnected(): void {}
}
