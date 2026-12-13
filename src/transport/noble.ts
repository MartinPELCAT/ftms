/**
 * Node.js transport backed by @abandonware/noble (macOS, Linux, Windows).
 * noble is an optional peer dependency and is loaded lazily, so importing the
 * rest of this library never pulls in native modules.
 */
import { BleError, TransportUnavailableError, type BleAdapter, type BleDevice, type CharacteristicProperties, type GattCharacteristic, type GattService, type RequestDeviceOptions } from "../transport.ts";
import { compactUuid, normalizeUuid } from "../uuids.ts";

/* Minimal structural types for the parts of noble we use. */
interface NobleCharacteristic {
  uuid: string;
  properties: string[];
  readAsync(): Promise<Buffer>;
  writeAsync(data: Buffer, withoutResponse: boolean): Promise<void>;
  subscribeAsync(): Promise<void>;
  unsubscribeAsync(): Promise<void>;
  on(event: "data", listener: (data: Buffer, isNotification: boolean) => void): void;
  removeListener(event: "data", listener: (data: Buffer, isNotification: boolean) => void): void;
}
interface NobleService {
  uuid: string;
  discoverCharacteristicsAsync(uuids?: string[]): Promise<NobleCharacteristic[]>;
}
interface NoblePeripheral {
  id: string;
  state: string;
  advertisement: { localName?: string; serviceUuids?: string[] };
  connectAsync(): Promise<void>;
  disconnectAsync(): Promise<void>;
  discoverServicesAsync(uuids?: string[]): Promise<NobleService[]>;
  on(event: "disconnect", listener: () => void): void;
  removeListener(event: "disconnect", listener: () => void): void;
}
interface Noble {
  state: string;
  on(event: "stateChange", listener: (state: string) => void): void;
  on(event: "discover", listener: (p: NoblePeripheral) => void): void;
  removeListener(event: string, listener: (...args: never[]) => void): void;
  startScanningAsync(serviceUuids?: string[], allowDuplicates?: boolean): Promise<void>;
  stopScanningAsync(): Promise<void>;
}

const toDataView = (b: Buffer) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export class NobleAdapter implements BleAdapter {
  readonly kind = "noble" as const;
  private noble: Noble | undefined;

  private async load(): Promise<Noble> {
    if (this.noble) return this.noble;
    const moduleName = "@abandonware/noble";
    try {
      const mod = (await import(moduleName)) as { default: Noble };
      this.noble = mod.default;
      return this.noble;
    } catch (err) {
      throw new TransportUnavailableError(`Cannot load ${moduleName}. Install it with "npm i ${moduleName}". (${String(err)})`);
    }
  }

  private async poweredOn(timeoutMs: number): Promise<Noble> {
    const noble = await this.load();
    if (noble.state === "poweredOn") return noble;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        noble.removeListener("stateChange", onState);
        reject(new TransportUnavailableError(`Bluetooth adapter not powered on (state: ${noble.state})`));
      }, timeoutMs);
      const onState = (state: string) => {
        if (state !== "poweredOn") return;
        clearTimeout(timer);
        noble.removeListener("stateChange", onState);
        resolve(noble);
      };
      noble.on("stateChange", onState);
    });
  }

  async isAvailable(): Promise<boolean> {
    try {
      await this.poweredOn(5000);
      return true;
    } catch {
      return false;
    }
  }

  /** Scans until a peripheral matches (by id, else by advertised service and optional name prefix). */
  async requestDevice(options: RequestDeviceOptions): Promise<BleDevice> {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const noble = await this.poweredOn(timeoutMs);
    const wanted = new Set(options.services.map((s) => compactUuid(s)));

    const peripheral = await new Promise<NoblePeripheral>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        noble.removeListener("discover", onDiscover);
        options.signal?.removeEventListener("abort", onAbort);
        noble.stopScanningAsync().catch(() => {});
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new BleError(`No matching device found within ${timeoutMs} ms`));
      }, timeoutMs);
      const onAbort = () => {
        cleanup();
        reject(options.signal?.reason ?? new BleError("Scan aborted"));
      };
      const onDiscover = (p: NoblePeripheral) => {
        if (options.deviceId) {
          if (p.id !== options.deviceId) return;
        } else {
          const advertised = (p.advertisement.serviceUuids ?? []).map((u) => compactUuid(u));
          if (!advertised.some((u) => wanted.has(u))) return;
          if (options.namePrefix && !p.advertisement.localName?.startsWith(options.namePrefix)) return;
        }
        cleanup();
        resolve(p);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      noble.on("discover", onDiscover);
      // With a device id we scan unfiltered: some trainers omit service UUIDs from advertisements.
      noble.startScanningAsync(options.deviceId ? [] : [...wanted], false).catch((err) => {
        cleanup();
        reject(err);
      });
    });

    return new NobleDevice(peripheral);
  }
}

class NobleDevice implements BleDevice {
  private readonly p: NoblePeripheral;
  private services: Map<string, NobleGattService> | undefined;

  constructor(p: NoblePeripheral) {
    this.p = p;
    p.on("disconnect", () => (this.services = undefined));
  }

  get id(): string {
    return this.p.id;
  }

  get name(): string | undefined {
    return this.p.advertisement.localName;
  }

  get connected(): boolean {
    return this.p.state === "connected";
  }

  async connect(): Promise<void> {
    await this.p.connectAsync();
  }

  async disconnect(): Promise<void> {
    await this.p.disconnectAsync();
  }

  private async discover(): Promise<Map<string, NobleGattService>> {
    if (!this.services) {
      const list = await this.p.discoverServicesAsync([]);
      this.services = new Map(list.map((s) => [normalizeUuid(s.uuid), new NobleGattService(s)]));
    }
    return this.services;
  }

  async getService(uuid: string): Promise<GattService | undefined> {
    return (await this.discover()).get(normalizeUuid(uuid));
  }

  async getServices(): Promise<GattService[]> {
    return [...(await this.discover()).values()];
  }

  onDisconnect(listener: () => void): () => void {
    this.p.on("disconnect", listener);
    return () => this.p.removeListener("disconnect", listener);
  }
}

class NobleGattService implements GattService {
  private readonly s: NobleService;
  private characteristics: Promise<Map<string, NobleGattCharacteristic>> | undefined;

  constructor(s: NobleService) {
    this.s = s;
  }

  get uuid(): string {
    return normalizeUuid(this.s.uuid);
  }

  private discover(): Promise<Map<string, NobleGattCharacteristic>> {
    this.characteristics ??= this.s
      .discoverCharacteristicsAsync([])
      .then((list) => new Map(list.map((c) => [normalizeUuid(c.uuid), new NobleGattCharacteristic(c)])));
    return this.characteristics;
  }

  async getCharacteristic(uuid: string): Promise<GattCharacteristic | undefined> {
    return (await this.discover()).get(normalizeUuid(uuid));
  }

  async getCharacteristics(): Promise<GattCharacteristic[]> {
    return [...(await this.discover()).values()];
  }
}

class NobleGattCharacteristic implements GattCharacteristic {
  private readonly c: NobleCharacteristic;

  constructor(c: NobleCharacteristic) {
    this.c = c;
  }

  get uuid(): string {
    return normalizeUuid(this.c.uuid);
  }

  get properties(): CharacteristicProperties {
    const p = new Set(this.c.properties);
    return {
      read: p.has("read"),
      write: p.has("write"),
      writeWithoutResponse: p.has("writeWithoutResponse"),
      notify: p.has("notify"),
      indicate: p.has("indicate"),
    };
  }

  async read(): Promise<DataView> {
    return toDataView(await this.c.readAsync());
  }

  async write(data: Uint8Array, options: { withResponse?: boolean } = {}): Promise<void> {
    await this.c.writeAsync(Buffer.from(data), !(options.withResponse ?? true));
  }

  async subscribe(listener: (data: DataView) => void): Promise<() => Promise<void>> {
    const handler = (data: Buffer) => listener(toDataView(data));
    this.c.on("data", handler);
    try {
      await this.c.subscribeAsync();
    } catch (err) {
      this.c.removeListener("data", handler);
      throw err;
    }
    return async () => {
      this.c.removeListener("data", handler);
      await this.c.unsubscribeAsync().catch(() => {});
    };
  }
}
