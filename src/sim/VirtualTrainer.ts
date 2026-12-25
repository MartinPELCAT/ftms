import {
  MachineStatusOpCode,
  ResultCode,
  decodeControlPointRequest,
  encodeControlPointResponse,
  encodeFitnessMachineFeature,
  encodeIndoorBikeData,
  encodeSupportedPowerRange,
  encodeSupportedResistanceLevelRange,
  type IndoorBikeSimulation,
} from "../codecs/ftms.ts";
import { encodeCscMeasurement, encodeCyclingPowerMeasurement, encodeHeartRateMeasurement } from "../codecs/sensors.ts";
import { ByteWriter, toFixed } from "../bytes.ts";
import { Characteristics, Services } from "../uuids.ts";
import { VirtualDevice, type VirtualCharacteristic } from "./gatt.ts";

export type TrainerMode = "idle" | "erg" | "sim" | "resistance";

export interface VirtualTrainerOptions {
  id?: string;
  name?: string;
  /** Notification period. Real trainers use 250 ms – 1 s. Default 250 ms. */
  tickMs?: number;
  /** Disable the internal timer and drive time with tick() (deterministic tests). */
  manualClock?: boolean;
  /** Total mass of rider + bike in kg. Default 85. */
  massKg?: number;
}

/**
 * A virtual FTMS smart trainer. The "rider" is driven through setRiderPower()/setRiderCadence(),
 * the "app" talks to it through the regular GATT interface.
 */
export class VirtualTrainer extends VirtualDevice {
  mode: TrainerMode = "idle";
  /** What the virtual legs produce in SIM / resistance mode. */
  riderPower = 150;
  riderCadence = 88;
  targetPower = 0;
  resistanceLevel = 0;
  simulation: IndoorBikeSimulation = { windSpeed: 0, grade: 0, crr: 0.004, cw: 0.51 };
  /** Simulated wheel speed, m/s. */
  speed = 0;
  distance = 0;
  elapsed = 0;
  power = 0;
  cadence = 0;
  /** When false, control point writes are rejected with ControlNotPermitted until RequestControl. */
  controlGranted = false;
  /** Log of decoded control point requests (useful in tests and debug overlays). */
  readonly commandLog: { at: number; op: string }[] = [];

  private readonly opts: Required<VirtualTrainerOptions>;
  private readonly chars: Map<string, VirtualCharacteristic>;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: VirtualTrainerOptions = {}) {
    const opts: Required<VirtualTrainerOptions> = {
      id: "virtual-trainer",
      name: "Virtual Trainer",
      tickMs: 250,
      manualClock: false,
      massKg: 85,
      ...options,
    };
    super(opts.id, opts.name);
    this.opts = opts;

    this.chars = this.addService(Services.FitnessMachine, [
      {
        uuid: Characteristics.FitnessMachineFeature,
        properties: { read: true },
        onRead: () =>
          encodeFitnessMachineFeature(
            { cadence: true, totalDistance: true, resistanceLevel: true, powerMeasurement: true, elapsedTime: true },
            { powerTarget: true, resistanceTarget: true, indoorBikeSimulation: true, wheelCircumference: true },
          ),
      },
      { uuid: Characteristics.IndoorBikeData, properties: { notify: true } },
      {
        uuid: Characteristics.SupportedPowerRange,
        properties: { read: true },
        onRead: () => encodeSupportedPowerRange({ min: 0, max: 2000, increment: 1 }),
      },
      {
        uuid: Characteristics.SupportedResistanceLevelRange,
        properties: { read: true },
        onRead: () => encodeSupportedResistanceLevelRange({ min: 0, max: 20, increment: 1 }),
      },
      { uuid: Characteristics.FitnessMachineStatus, properties: { notify: true } },
      { uuid: Characteristics.TrainingStatus, properties: { read: true, notify: true }, onRead: () => Uint8Array.of(0, 1) },
      {
        uuid: Characteristics.FitnessMachineControlPoint,
        properties: { write: true, indicate: true },
        onWrite: (d) => this.onControlPoint(d),
      },
    ]);
  }

  protected override onConnect(): void {
    if (!this.opts.manualClock && !this.timer) {
      this.timer = setInterval(() => this.tick(this.opts.tickMs / 1000), this.opts.tickMs);
      // Never keep a Node process alive just for the simulator.
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  protected override onDisconnected(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.controlGranted = false;
  }

  setRiderPower(watts: number): void {
    this.riderPower = Math.max(0, watts);
  }

  setRiderCadence(rpm: number): void {
    this.riderCadence = Math.max(0, rpm);
  }

  /** Advances the simulation by dt seconds and notifies Indoor Bike Data. */
  tick(dt: number): void {
    this.elapsed += dt;
    const pedalling = this.riderCadence > 0 && this.riderPower > 0;
    this.cadence = pedalling ? this.riderCadence + (Math.random() - 0.5) * 2 : 0;

    if (this.mode === "erg" && pedalling) {
      // ERG: the brake holds the target regardless of rider effort (with a short ramp).
      this.power += (this.targetPower - this.power) * Math.min(1, dt * 2);
    } else if (this.mode === "resistance" && pedalling) {
      this.power = this.riderPower * (0.6 + this.resistanceLevel / 25);
    } else {
      this.power = pedalling ? this.riderPower : 0;
    }

    this.speed = stepSpeed(this.speed, this.power, this.simulation, this.opts.massKg, dt);
    this.distance += this.speed * dt;

    const ibd = this.chars.get(Characteristics.IndoorBikeData)!;
    ibd.notify(
      encodeIndoorBikeData({
        instantaneousSpeed: this.speed * 3.6,
        instantaneousCadence: Math.max(0, this.cadence),
        totalDistance: this.distance,
        resistanceLevel: Math.round(this.resistanceLevel),
        instantaneousPower: Math.round(this.power),
        elapsedTime: Math.floor(this.elapsed),
      }),
    );
  }

  private respond(opCode: number, result: number): void {
    this.chars.get(Characteristics.FitnessMachineControlPoint)!.notify(encodeControlPointResponse(opCode, result));
  }

  private status(bytes: Uint8Array): void {
    this.chars.get(Characteristics.FitnessMachineStatus)!.notify(bytes);
  }

  private onControlPoint(data: DataView): void {
    const { opCode, request } = decodeControlPointRequest(data);
    this.commandLog.push({ at: Date.now(), op: request.op });
    if (this.commandLog.length > 200) this.commandLog.shift();

    if (request.op === "unknown") return this.respond(opCode, ResultCode.OpCodeNotSupported);
    if (request.op === "requestControl") {
      this.controlGranted = true;
      return this.respond(opCode, ResultCode.Success);
    }
    if (!this.controlGranted) return this.respond(opCode, ResultCode.ControlNotPermitted);

    switch (request.op) {
      case "reset":
        this.mode = "idle";
        this.controlGranted = false;
        this.respond(opCode, ResultCode.Success);
        this.status(Uint8Array.of(MachineStatusOpCode.Reset));
        return;
      case "setTargetPower":
        this.mode = "erg";
        this.targetPower = Math.max(0, Math.min(2000, request.watts));
        this.respond(opCode, ResultCode.Success);
        this.status(new ByteWriter().u8(MachineStatusOpCode.TargetPowerChanged).s16(this.targetPower).toBytes());
        return;
      case "setTargetResistanceLevel":
        this.mode = "resistance";
        this.resistanceLevel = request.level;
        this.respond(opCode, ResultCode.Success);
        return;
      case "setIndoorBikeSimulation": {
        this.mode = "sim";
        this.simulation = request.params;
        this.respond(opCode, ResultCode.Success);
        const p = request.params;
        this.status(
          new ByteWriter()
            .u8(MachineStatusOpCode.IndoorBikeSimulationParametersChanged)
            .s16(toFixed(p.windSpeed, 0.001, -0x8000, 0x7fff))
            .s16(toFixed(p.grade, 0.01, -0x8000, 0x7fff))
            .u8(toFixed(p.crr, 0.0001, 0, 0xff))
            .u8(toFixed(p.cw, 0.01, 0, 0xff))
            .toBytes(),
        );
        return;
      }
      case "startOrResume":
        this.respond(opCode, ResultCode.Success);
        this.status(Uint8Array.of(MachineStatusOpCode.StartedOrResumedByUser));
        return;
      case "stopOrPause":
        this.respond(opCode, ResultCode.Success);
        this.status(Uint8Array.of(MachineStatusOpCode.StoppedOrPausedByUser, request.action === "pause" ? 2 : 1));
        return;
      case "setWheelCircumference":
        return this.respond(opCode, ResultCode.Success);
      case "setTargetInclination":
      case "setTargetSpeed":
      case "setTargetHeartRate":
      case "setTargetedCadence":
      case "spinDownControl":
        return this.respond(opCode, ResultCode.OpCodeNotSupported);
    }
  }

  /** Simulates another app (or the trainer's button) taking control away. */
  revokeControl(): void {
    this.controlGranted = false;
    this.status(Uint8Array.of(MachineStatusOpCode.ControlPermissionLost));
  }

}

/** Longitudinal bike physics (gravity, rolling resistance, air drag), simplified for the simulator. */
function stepSpeed(v: number, power: number, sim: IndoorBikeSimulation, mass: number, dt: number): number {
  const g = 9.81;
  const theta = Math.atan(sim.grade / 100);
  const airSpeed = v + sim.windSpeed;
  const resist =
    mass * g * Math.sin(theta) + mass * g * Math.cos(theta) * sim.crr + sim.cw * airSpeed * Math.abs(airSpeed);
  const drive = power / Math.max(v, 1);
  const next = v + ((drive - resist) / (mass + 1.5)) * dt;
  return Math.max(0, next);
}

/** A virtual heart-rate strap whose HR follows a supplied power function. */
export class VirtualHeartRateMonitor extends VirtualDevice {
  heartRate = 70;
  private readonly measurement: VirtualCharacteristic;
  private readonly powerSource: () => number;
  private readonly tickMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(powerSource: () => number, options: { id?: string; name?: string; tickMs?: number } = {}) {
    super(options.id ?? "virtual-hrm", options.name ?? "Virtual HRM");
    this.powerSource = powerSource;
    this.tickMs = options.tickMs ?? 1000;
    this.measurement = this.addService(Services.HeartRate, [
      { uuid: Characteristics.HeartRateMeasurement, properties: { notify: true } },
    ]).get(Characteristics.HeartRateMeasurement)!;
    this.addService(Services.Battery, [
      { uuid: Characteristics.BatteryLevel, properties: { read: true }, onRead: () => Uint8Array.of(87) },
    ]);
  }

  protected override onConnect(): void {
    this.timer ??= setInterval(() => this.tick(this.tickMs / 1000), this.tickMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  protected override onDisconnected(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(dt: number): void {
    // Saturating response: ~120 bpm at 150 W, ~170 bpm at 500 W, never above ~190.
    const target = 62 + 128 * (1 - Math.exp(-Math.max(0, this.powerSource()) / 260));
    this.heartRate += (target - this.heartRate) * Math.min(1, dt / 20);
    const rr = 60_000 / this.heartRate;
    this.measurement.notify(
      encodeHeartRateMeasurement({ heartRate: Math.round(this.heartRate), sensorContact: true, rrIntervals: [rr] }),
    );
  }
}

/** Virtual power pedals: power and crank turns of a supplied rider, on the power and the cadence services. */
export class VirtualPowerPedals extends VirtualDevice {
  private readonly rider: () => { power: number; cadence: number };
  private readonly power: VirtualCharacteristic;
  private readonly cadence: VirtualCharacteristic;
  private readonly tickMs: number;
  private turns = 0;
  /** Seconds since the start, for the time of the last whole turn (1/1024 s). */
  private elapsed = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(rider: () => { power: number; cadence: number }, options: { id?: string; name?: string; tickMs?: number } = {}) {
    super(options.id ?? "virtual-pedals", options.name ?? "Virtual Pedals");
    this.rider = rider;
    this.tickMs = options.tickMs ?? 500;
    const notify = { notify: true };
    this.power = this.addService(Services.CyclingPower, [{ uuid: Characteristics.CyclingPowerMeasurement, properties: notify }]).get(Characteristics.CyclingPowerMeasurement)!;
    this.cadence = this.addService(Services.CyclingSpeedAndCadence, [{ uuid: Characteristics.CscMeasurement, properties: notify }]).get(Characteristics.CscMeasurement)!;
  }

  protected override onConnect(): void {
    this.timer ??= setInterval(() => this.tick(this.tickMs / 1000), this.tickMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  protected override onDisconnected(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  tick(dt: number): void {
    const { power, cadence } = this.rider();
    this.turns += (cadence / 60) * dt;
    this.elapsed += dt;
    const sinceTurn = cadence > 0 ? ((this.turns % 1) * 60) / cadence : 0;
    const crank = { cumulativeRevolutions: Math.floor(this.turns), lastEventTime: Math.round(Math.max(0, this.elapsed - sinceTurn) * 1024) };
    this.power.notify(encodeCyclingPowerMeasurement({ instantaneousPower: power, crank }));
    this.cadence.notify(encodeCscMeasurement({ crank }));
  }
}
