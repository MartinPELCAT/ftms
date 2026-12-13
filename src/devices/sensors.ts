import { Emitter } from "../emitter.ts";
import {
  RevolutionRate,
  decodeCscMeasurement,
  decodeCyclingPowerMeasurement,
  decodeHeartRateMeasurement,
  decodeRscMeasurement,
  type CyclingPowerMeasurement,
  type HeartRateMeasurement,
  type RscMeasurement,
} from "../codecs/sensors.ts";
import type { BleAdapter, BleDevice, RequestDeviceOptions } from "../transport.ts";
import { Characteristics, Services } from "../uuids.ts";
import { readBatteryLevel, requireCharacteristic, requireService } from "./gatt.ts";

interface SensorEvents<T> extends Record<string, unknown> {
  data: T;
  disconnected: undefined;
  error: Error;
}

/** Shared lifecycle for single-measurement notify sensors. */
abstract class NotifySensor<T> extends Emitter<SensorEvents<T>> {
  readonly device: BleDevice;
  latest: T | undefined;
  private unsubscribe: (() => Promise<void>) | undefined;
  private offDisconnect: () => void = () => {};

  protected constructor(device: BleDevice) {
    super();
    this.device = device;
  }

  get name(): string {
    return this.device.name ?? this.device.id;
  }

  protected abstract decode(data: DataView): T;

  protected async start(serviceUuid: string, characteristicUuid: string): Promise<void> {
    if (!this.device.connected) await this.device.connect();
    const service = await requireService(this.device, serviceUuid);
    const characteristic = await requireCharacteristic(service, characteristicUuid);
    this.offDisconnect = this.device.onDisconnect(() => this.emit("disconnected", undefined));
    this.unsubscribe = await characteristic.subscribe((d) => {
      try {
        this.latest = this.decode(d);
        this.emit("data", this.latest);
      } catch (err) {
        this.emit("error", err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  readBatteryLevel(): Promise<number | undefined> {
    return readBatteryLevel(this.device);
  }

  async disconnect(): Promise<void> {
    await this.unsubscribe?.().catch(() => {});
    this.offDisconnect();
    if (this.device.connected) await this.device.disconnect();
    this.emit("disconnected", undefined);
  }
}

async function requestSensor(
  adapter: BleAdapter,
  service: string,
  request: Partial<RequestDeviceOptions>,
): Promise<BleDevice> {
  return adapter.requestDevice({
    ...request,
    services: request.services ?? [service],
    optionalServices: [Services.Battery, Services.DeviceInformation, ...(request.optionalServices ?? [])],
  });
}

/* ------------------------------------------------------------------ */

export class HeartRateMonitor extends NotifySensor<HeartRateMeasurement> {
  static readonly services = [Services.HeartRate];

  static async request(adapter: BleAdapter, request: Partial<RequestDeviceOptions> = {}): Promise<HeartRateMonitor> {
    return HeartRateMonitor.connect(await requestSensor(adapter, Services.HeartRate, request));
  }

  static async connect(device: BleDevice): Promise<HeartRateMonitor> {
    const hrm = new HeartRateMonitor(device);
    await hrm.start(Services.HeartRate, Characteristics.HeartRateMeasurement);
    return hrm;
  }

  protected decode(data: DataView): HeartRateMeasurement {
    return decodeHeartRateMeasurement(data);
  }
}

/* ------------------------------------------------------------------ */

export interface PowerSample {
  /** watts */
  power: number;
  /** rpm, derived from crank revolution data when available */
  cadence?: number;
  /** km/h, derived from wheel revolution data when available */
  speed?: number;
  raw: CyclingPowerMeasurement;
}

export class CyclingPowerMeter extends NotifySensor<PowerSample> {
  static readonly services = [Services.CyclingPower];

  /** Wheel circumference in mm, used to turn wheel revolutions into speed. */
  wheelCircumferenceMm = 2105;
  private readonly crank = new RevolutionRate(0x10000, 1024);
  private readonly wheel = new RevolutionRate(0x100000000, 2048);

  static async request(adapter: BleAdapter, request: Partial<RequestDeviceOptions> = {}): Promise<CyclingPowerMeter> {
    return CyclingPowerMeter.connect(await requestSensor(adapter, Services.CyclingPower, request));
  }

  static async connect(device: BleDevice): Promise<CyclingPowerMeter> {
    const meter = new CyclingPowerMeter(device);
    await meter.start(Services.CyclingPower, Characteristics.CyclingPowerMeasurement);
    return meter;
  }

  protected decode(data: DataView): PowerSample {
    const raw = decodeCyclingPowerMeasurement(data);
    const sample: PowerSample = { power: raw.instantaneousPower, raw };
    if (raw.crank) sample.cadence = this.crank.update(raw.crank.cumulativeRevolutions, raw.crank.lastEventTime);
    if (raw.wheel) {
      const rpm = this.wheel.update(raw.wheel.cumulativeRevolutions, raw.wheel.lastEventTime);
      sample.speed = (rpm * this.wheelCircumferenceMm * 60) / 1e6;
    }
    return sample;
  }
}

/* ------------------------------------------------------------------ */

export interface SpeedCadenceSample {
  /** rpm */
  cadence?: number;
  /** km/h */
  speed?: number;
}

export class SpeedCadenceSensor extends NotifySensor<SpeedCadenceSample> {
  static readonly services = [Services.CyclingSpeedAndCadence];

  wheelCircumferenceMm = 2105;
  private readonly crank = new RevolutionRate(0x10000, 1024);
  private readonly wheel = new RevolutionRate(0x100000000, 1024);

  static async request(adapter: BleAdapter, request: Partial<RequestDeviceOptions> = {}): Promise<SpeedCadenceSensor> {
    return SpeedCadenceSensor.connect(await requestSensor(adapter, Services.CyclingSpeedAndCadence, request));
  }

  static async connect(device: BleDevice): Promise<SpeedCadenceSensor> {
    const sensor = new SpeedCadenceSensor(device);
    await sensor.start(Services.CyclingSpeedAndCadence, Characteristics.CscMeasurement);
    return sensor;
  }

  protected decode(data: DataView): SpeedCadenceSample {
    const m = decodeCscMeasurement(data);
    const out: SpeedCadenceSample = {};
    if (m.crank) out.cadence = this.crank.update(m.crank.cumulativeRevolutions, m.crank.lastEventTime);
    if (m.wheel) {
      const rpm = this.wheel.update(m.wheel.cumulativeRevolutions, m.wheel.lastEventTime);
      out.speed = (rpm * this.wheelCircumferenceMm * 60) / 1e6;
    }
    return out;
  }
}

/* ------------------------------------------------------------------ */

export class RunningSpeedCadenceSensor extends NotifySensor<RscMeasurement> {
  static readonly services = [Services.RunningSpeedAndCadence];

  static async request(adapter: BleAdapter, request: Partial<RequestDeviceOptions> = {}): Promise<RunningSpeedCadenceSensor> {
    return RunningSpeedCadenceSensor.connect(await requestSensor(adapter, Services.RunningSpeedAndCadence, request));
  }

  static async connect(device: BleDevice): Promise<RunningSpeedCadenceSensor> {
    const sensor = new RunningSpeedCadenceSensor(device);
    await sensor.start(Services.RunningSpeedAndCadence, Characteristics.RscMeasurement);
    return sensor;
  }

  protected decode(data: DataView): RscMeasurement {
    return decodeRscMeasurement(data);
  }
}
