import { Emitter } from "../emitter.ts";
import {
  ControlOpCode,
  ControlPoint,
  ResultCode,
  decodeControlPointResponse,
  decodeFitnessMachineFeature,
  decodeIndoorBikeData,
  decodeMachineStatus,
  decodeSupportedHeartRateRange,
  decodeSupportedInclinationRange,
  decodeSupportedPowerRange,
  decodeSupportedResistanceLevelRange,
  decodeSupportedSpeedRange,
  decodeTrainingStatus,
  opCodeName,
  resultCodeName,
  type ControlPointResponse,
  type FitnessMachineFeatures,
  type IndoorBikeData,
  type IndoorBikeSimulation,
  type MachineStatus,
  type Range,
  type TrainingStatus,
} from "../codecs/ftms.ts";
import { BleError, withTimeout, type BleAdapter, type BleDevice, type GattCharacteristic, type GattService, type RequestDeviceOptions } from "../transport.ts";
import { Characteristics, Services } from "../uuids.ts";
import { optionalCharacteristic, readOptional, requireService } from "./gatt.ts";

export interface IndoorBikeSnapshot extends IndoorBikeData {
  /** ms since epoch when the last packet was received */
  receivedAt: number;
}

export interface FitnessMachineEvents extends Record<string, unknown> {
  /** Latest merged Indoor Bike Data (multi-packet notifications are merged). */
  indoorBikeData: IndoorBikeSnapshot;
  status: MachineStatus;
  trainingStatus: TrainingStatus;
  controlResponse: ControlPointResponse;
  controlPermissionLost: undefined;
  disconnected: undefined;
  error: Error;
}

export interface SupportedRanges {
  speed?: Range;
  inclination?: Range;
  resistance?: Range;
  heartRate?: Range;
  power?: Range;
}

export interface FitnessMachineOptions {
  /** Per-command timeout waiting for the control point indication. Default 3000 ms. */
  commandTimeoutMs?: number;
  /** Re-request control automatically when the trainer reports "control permission lost" or "control not permitted". Default true. */
  autoReclaimControl?: boolean;
}

export class ControlPointError extends BleError {
  override name = "ControlPointError";
  readonly requestOpCode: number;
  readonly resultCode: number;

  constructor(requestOpCode: number, resultCode: number) {
    super(`Control point ${opCodeName(requestOpCode)} failed: ${resultCodeName(resultCode)}`);
    this.requestOpCode = requestOpCode;
    this.resultCode = resultCode;
  }
}

interface QueuedCommand {
  payload: Uint8Array;
  /** Commands with the same key replace each other while still waiting in the queue. */
  coalesceKey?: string;
  waiters: { resolve: (r: ControlPointResponse) => void; reject: (e: unknown) => void }[];
}

/**
 * A Bluetooth FTMS smart trainer (Fitness Machine Service 0x1826).
 *
 * ```ts
 * const trainer = await FitnessMachine.request(adapter);
 * trainer.on("indoorBikeData", (d) => console.log(d.instantaneousPower));
 * await trainer.requestControl();
 * await trainer.setSimulation({ grade: 4.5 });
 * ```
 */
export class FitnessMachine extends Emitter<FitnessMachineEvents> {
  static readonly services = [Services.FitnessMachine];
  static readonly optionalServices = [Services.DeviceInformation, Services.Battery];

  readonly device: BleDevice;
  features: FitnessMachineFeatures | undefined;
  ranges: SupportedRanges = {};
  latest: IndoorBikeSnapshot | undefined;

  private readonly service: GattService;
  private readonly controlPoint: GattCharacteristic | undefined;
  private readonly options: Required<FitnessMachineOptions>;
  private readonly unsubscribers: (() => Promise<void>)[] = [];
  private readonly queue: QueuedCommand[] = [];
  private pumping = false;
  private inflight: { opCode: number; resolve: (r: ControlPointResponse) => void } | undefined;
  private controlGranted = false;
  private simulation: IndoorBikeSimulation = { windSpeed: 0, grade: 0, crr: 0.004, cw: 0.51 };
  private offDisconnect: () => void = () => {};

  private constructor(
    device: BleDevice,
    service: GattService,
    controlPoint: GattCharacteristic | undefined,
    options: FitnessMachineOptions,
  ) {
    super();
    this.device = device;
    this.service = service;
    this.controlPoint = controlPoint;
    this.options = { commandTimeoutMs: 3000, autoReclaimControl: true, ...options };
  }

  /** Prompts for / scans for an FTMS device, connects and initialises it. */
  static async request(
    adapter: BleAdapter,
    request: Partial<RequestDeviceOptions> = {},
    options: FitnessMachineOptions = {},
  ): Promise<FitnessMachine> {
    const device = await adapter.requestDevice({
      ...request,
      services: request.services ?? FitnessMachine.services,
      optionalServices: [...FitnessMachine.optionalServices, ...(request.optionalServices ?? [])],
    });
    return FitnessMachine.connect(device, options);
  }

  /** Initialises an FTMS session on an already discovered device. */
  static async connect(device: BleDevice, options: FitnessMachineOptions = {}): Promise<FitnessMachine> {
    if (!device.connected) await device.connect();
    const service = await requireService(device, Services.FitnessMachine);
    const controlPoint = await optionalCharacteristic(service, Characteristics.FitnessMachineControlPoint);
    const machine = new FitnessMachine(device, service, controlPoint, options);
    try {
      await machine.init();
    } catch (err) {
      await machine.disconnect().catch(() => {});
      throw err;
    }
    return machine;
  }

  get name(): string {
    return this.device.name ?? this.device.id;
  }

  get canControl(): boolean {
    return this.controlPoint !== undefined;
  }

  get hasControl(): boolean {
    return this.controlGranted;
  }

  private async init(): Promise<void> {
    this.offDisconnect = this.device.onDisconnect(() => {
      this.controlGranted = false;
      this.failQueue(new BleError("Device disconnected"));
      this.emit("disconnected", undefined);
    });

    const s = this.service;
    this.features = await readOptional(s, Characteristics.FitnessMachineFeature, decodeFitnessMachineFeature);
    const [speed, inclination, resistance, heartRate, power] = await Promise.all([
      readOptional(s, Characteristics.SupportedSpeedRange, decodeSupportedSpeedRange),
      readOptional(s, Characteristics.SupportedInclinationRange, decodeSupportedInclinationRange),
      readOptional(s, Characteristics.SupportedResistanceLevelRange, decodeSupportedResistanceLevelRange),
      readOptional(s, Characteristics.SupportedHeartRateRange, decodeSupportedHeartRateRange),
      readOptional(s, Characteristics.SupportedPowerRange, decodeSupportedPowerRange),
    ]);
    this.ranges = { speed, inclination, resistance, heartRate, power };

    // Indications on the control point must be enabled before any write, per FTMS 4.16.
    if (this.controlPoint) {
      this.unsubscribers.push(await this.controlPoint.subscribe((d) => this.onControlPoint(d)));
    }
    await this.subscribeIfPresent(Characteristics.FitnessMachineStatus, (d) => this.onStatus(d));
    await this.subscribeIfPresent(Characteristics.TrainingStatus, (d) =>
      this.emit("trainingStatus", decodeTrainingStatus(d)),
    );
    const subscribed = await this.subscribeIfPresent(Characteristics.IndoorBikeData, (d) => this.onIndoorBikeData(d));
    if (!subscribed) throw new BleError("Fitness machine does not expose Indoor Bike Data (0x2AD2): not a bike trainer?");
  }

  private async subscribeIfPresent(uuid: string, listener: (d: DataView) => void): Promise<boolean> {
    const c = await optionalCharacteristic(this.service, uuid);
    if (!c || !(c.properties.notify || c.properties.indicate)) return false;
    this.unsubscribers.push(
      await c.subscribe((d) => {
        try {
          listener(d);
        } catch (err) {
          this.emit("error", err instanceof Error ? err : new Error(String(err)));
        }
      }),
    );
    return true;
  }

  private onIndoorBikeData(data: DataView): void {
    const packet = decodeIndoorBikeData(data);
    // Fields from a multi-packet sequence are merged into one rolling snapshot.
    this.latest = { ...this.latest, ...packet, receivedAt: Date.now() };
    this.emit("indoorBikeData", this.latest);
  }

  private onStatus(data: DataView): void {
    const status = decodeMachineStatus(data);
    if (status.type === "controlPermissionLost") {
      this.controlGranted = false;
      this.emit("controlPermissionLost", undefined);
      if (this.options.autoReclaimControl) this.requestControl().catch((e) => this.emit("error", e));
    }
    if (status.type === "reset") this.controlGranted = false;
    this.emit("status", status);
  }

  private onControlPoint(data: DataView): void {
    let response: ControlPointResponse;
    try {
      response = decodeControlPointResponse(data);
    } catch (err) {
      this.emit("error", err as Error);
      return;
    }
    this.emit("controlResponse", response);
    if (this.inflight && this.inflight.opCode === response.requestOpCode) {
      const { resolve } = this.inflight;
      this.inflight = undefined;
      resolve(response);
    }
  }

  /* -------------------------- control point -------------------------- */

  private enqueue(payload: Uint8Array, coalesceKey?: string): Promise<ControlPointResponse> {
    if (!this.controlPoint) return Promise.reject(new BleError("This fitness machine has no control point"));
    return new Promise((resolve, reject) => {
      const existing = coalesceKey ? this.queue.find((q) => q.coalesceKey === coalesceKey) : undefined;
      if (existing) {
        existing.payload = payload;
        existing.waiters.push({ resolve, reject });
      } else {
        this.queue.push({ payload, coalesceKey, waiters: [{ resolve, reject }] });
      }
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const cmd = this.queue.shift()!;
        try {
          const response = await this.execute(cmd.payload, true);
          cmd.waiters.forEach((w) => w.resolve(response));
        } catch (err) {
          cmd.waiters.forEach((w) => w.reject(err));
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async execute(payload: Uint8Array, allowReclaim: boolean): Promise<ControlPointResponse> {
    const opCode = payload[0]!;
    const response = await withTimeout(
      new Promise<ControlPointResponse>((resolve, reject) => {
        this.inflight = { opCode, resolve };
        this.controlPoint!.write(payload, { withResponse: true }).catch(reject);
      }),
      this.options.commandTimeoutMs,
      `Timed out waiting for ${opCodeName(opCode)} response`,
    ).finally(() => {
      if (this.inflight?.opCode === opCode) this.inflight = undefined;
    });

    if (response.ok) {
      if (opCode === ControlOpCode.RequestControl) this.controlGranted = true;
      if (opCode === ControlOpCode.Reset) this.controlGranted = false;
      return response;
    }
    if (
      response.resultCode === ResultCode.ControlNotPermitted &&
      allowReclaim &&
      this.options.autoReclaimControl &&
      opCode !== ControlOpCode.RequestControl
    ) {
      this.controlGranted = false;
      await this.execute(ControlPoint.requestControl(), false);
      return this.execute(payload, false);
    }
    throw new ControlPointError(opCode, response.resultCode);
  }

  private failQueue(err: Error): void {
    for (const cmd of this.queue.splice(0)) cmd.waiters.forEach((w) => w.reject(err));
  }

  async requestControl(): Promise<void> {
    await this.enqueue(ControlPoint.requestControl(), "requestControl");
  }

  /** Requests control only when not already granted. */
  async ensureControl(): Promise<void> {
    if (!this.controlGranted) await this.requestControl();
  }

  async reset(): Promise<void> {
    await this.enqueue(ControlPoint.reset());
  }

  async start(): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.startOrResume());
  }

  async stop(): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.stop());
  }

  async pause(): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.pause());
  }

  /** ERG mode. The value is clamped to the advertised supported power range. */
  async setTargetPower(watts: number): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.setTargetPower(clampToRange(watts, this.ranges.power)), "target");
  }

  async setTargetResistanceLevel(level: number): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.setTargetResistanceLevel(clampToRange(level, this.ranges.resistance)), "target");
  }

  async setTargetInclination(percent: number): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.setTargetInclination(clampToRange(percent, this.ranges.inclination)), "target");
  }

  async setTargetedCadence(rpm: number): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.setTargetedCadence(rpm), "cadence");
  }

  /**
   * SIM mode. Unspecified parameters keep their previous value
   * (defaults: no wind, 0 %, Crr 0.004, Cw 0.51 kg/m). Rapid calls are coalesced.
   */
  async setSimulation(params: Partial<IndoorBikeSimulation>): Promise<void> {
    this.simulation = { ...this.simulation, ...params };
    await this.ensureControl();
    await this.enqueue(ControlPoint.setIndoorBikeSimulation(this.simulation), "target");
  }

  get simulationParameters(): Readonly<IndoorBikeSimulation> {
    return this.simulation;
  }

  async setWheelCircumference(mm: number): Promise<void> {
    await this.ensureControl();
    await this.enqueue(ControlPoint.setWheelCircumference(mm));
  }

  /** Starts a spin-down calibration. Watch `status` events of type "spinDownStatus". */
  async startSpinDown(): Promise<{ targetSpeedLow: number; targetSpeedHigh: number } | undefined> {
    await this.ensureControl();
    const res = await this.enqueue(ControlPoint.spinDown("start"));
    return res.spinDown;
  }

  async disconnect(): Promise<void> {
    this.failQueue(new BleError("Disconnecting"));
    for (const unsubscribe of this.unsubscribers.splice(0)) await unsubscribe().catch(() => {});
    this.offDisconnect();
    this.controlGranted = false;
    if (this.device.connected) await this.device.disconnect();
    this.emit("disconnected", undefined);
  }
}

function clampToRange(value: number, range: Range | undefined): number {
  if (!range) return value;
  return Math.min(range.max, Math.max(range.min, value));
}
