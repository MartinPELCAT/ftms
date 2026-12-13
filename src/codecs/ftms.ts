/**
 * Fitness Machine Service (FTMS 1.0, service 0x1826) codecs.
 * Field layouts and resolutions follow the Bluetooth GATT Specification Supplement.
 */
import { ByteReader, ByteWriter, DecodeError, bit, toFixed } from "../bytes.ts";

/* ------------------------------------------------------------------ */
/* 0x2ACC Fitness Machine Feature                                      */
/* ------------------------------------------------------------------ */

const MACHINE_FEATURE_BITS = [
  "averageSpeed",
  "cadence",
  "totalDistance",
  "inclination",
  "elevationGain",
  "pace",
  "stepCount",
  "resistanceLevel",
  "strideCount",
  "expendedEnergy",
  "heartRateMeasurement",
  "metabolicEquivalent",
  "elapsedTime",
  "remainingTime",
  "powerMeasurement",
  "forceOnBeltAndPowerOutput",
  "userDataRetention",
] as const;

const TARGET_SETTING_BITS = [
  "speedTarget",
  "inclinationTarget",
  "resistanceTarget",
  "powerTarget",
  "heartRateTarget",
  "targetedExpendedEnergy",
  "targetedStepNumber",
  "targetedStrideNumber",
  "targetedDistance",
  "targetedTrainingTime",
  "targetedTimeInTwoHeartRateZones",
  "targetedTimeInThreeHeartRateZones",
  "targetedTimeInFiveHeartRateZones",
  "indoorBikeSimulation",
  "wheelCircumference",
  "spinDownControl",
  "targetedCadence",
] as const;

export type MachineFeature = (typeof MACHINE_FEATURE_BITS)[number];
export type TargetSettingFeature = (typeof TARGET_SETTING_BITS)[number];

export interface FitnessMachineFeatures {
  machine: Record<MachineFeature, boolean>;
  targetSettings: Record<TargetSettingFeature, boolean>;
  raw: { machine: number; targetSettings: number };
}

function flagsToRecord<K extends string>(names: readonly K[], flags: number): Record<K, boolean> {
  const out = {} as Record<K, boolean>;
  names.forEach((name, i) => (out[name] = bit(flags, i)));
  return out;
}

function recordToFlags<K extends string>(names: readonly K[], rec: Partial<Record<K, boolean>>): number {
  return names.reduce((acc, name, i) => (rec[name] ? acc | (1 << i) : acc), 0) >>> 0;
}

export function decodeFitnessMachineFeature(data: DataView): FitnessMachineFeatures {
  const r = new ByteReader(data);
  const machine = r.u32("machineFeatures");
  const targetSettings = r.u32("targetSettingFeatures");
  return {
    machine: flagsToRecord(MACHINE_FEATURE_BITS, machine),
    targetSettings: flagsToRecord(TARGET_SETTING_BITS, targetSettings),
    raw: { machine, targetSettings },
  };
}

export function encodeFitnessMachineFeature(
  machine: Partial<Record<MachineFeature, boolean>>,
  targetSettings: Partial<Record<TargetSettingFeature, boolean>>,
): Uint8Array {
  return new ByteWriter()
    .u32(recordToFlags(MACHINE_FEATURE_BITS, machine))
    .u32(recordToFlags(TARGET_SETTING_BITS, targetSettings))
    .toBytes();
}

/* ------------------------------------------------------------------ */
/* 0x2AD2 Indoor Bike Data                                              */
/* ------------------------------------------------------------------ */

/** All fields are optional: a trainer only sends what its flags announce. Units are SI-ish and human friendly. */
export interface IndoorBikeData {
  /** km/h */
  instantaneousSpeed?: number;
  /** km/h */
  averageSpeed?: number;
  /** rpm */
  instantaneousCadence?: number;
  /** rpm */
  averageCadence?: number;
  /** metres */
  totalDistance?: number;
  /** unitless, device specific */
  resistanceLevel?: number;
  /** watts */
  instantaneousPower?: number;
  /** watts */
  averagePower?: number;
  /** kcal */
  totalEnergy?: number;
  /** kcal/h */
  energyPerHour?: number;
  /** kcal/min */
  energyPerMinute?: number;
  /** bpm */
  heartRate?: number;
  metabolicEquivalent?: number;
  /** seconds */
  elapsedTime?: number;
  /** seconds */
  remainingTime?: number;
  /** True when the "More Data" flag was set (instantaneous speed is then absent, more packets follow). */
  moreData: boolean;
}

const IBD = {
  MoreData: 0,
  AverageSpeed: 1,
  InstantaneousCadence: 2,
  AverageCadence: 3,
  TotalDistance: 4,
  ResistanceLevel: 5,
  InstantaneousPower: 6,
  AveragePower: 7,
  ExpendedEnergy: 8,
  HeartRate: 9,
  MetabolicEquivalent: 10,
  ElapsedTime: 11,
  RemainingTime: 12,
} as const;

/** 0xFFFF / 0xFF mean "data not available" for energy fields. */
const notAvailable = (value: number, sentinel: number): number | undefined => (value === sentinel ? undefined : value);

export function decodeIndoorBikeData(data: DataView): IndoorBikeData {
  const r = new ByteReader(data);
  const flags = r.u16("flags");
  const out: IndoorBikeData = { moreData: bit(flags, IBD.MoreData) };

  // Bit 0 is inverted: 0 means Instantaneous Speed IS present.
  if (!out.moreData) out.instantaneousSpeed = r.u16("instantaneousSpeed") * 0.01;
  if (bit(flags, IBD.AverageSpeed)) out.averageSpeed = r.u16("averageSpeed") * 0.01;
  if (bit(flags, IBD.InstantaneousCadence)) out.instantaneousCadence = r.u16("instantaneousCadence") * 0.5;
  if (bit(flags, IBD.AverageCadence)) out.averageCadence = r.u16("averageCadence") * 0.5;
  if (bit(flags, IBD.TotalDistance)) out.totalDistance = r.u24("totalDistance");
  if (bit(flags, IBD.ResistanceLevel)) out.resistanceLevel = r.s16("resistanceLevel");
  if (bit(flags, IBD.InstantaneousPower)) out.instantaneousPower = r.s16("instantaneousPower");
  if (bit(flags, IBD.AveragePower)) out.averagePower = r.s16("averagePower");
  if (bit(flags, IBD.ExpendedEnergy)) {
    out.totalEnergy = notAvailable(r.u16("totalEnergy"), 0xffff);
    out.energyPerHour = notAvailable(r.u16("energyPerHour"), 0xffff);
    out.energyPerMinute = notAvailable(r.u8("energyPerMinute"), 0xff);
  }
  if (bit(flags, IBD.HeartRate)) out.heartRate = r.u8("heartRate");
  if (bit(flags, IBD.MetabolicEquivalent)) out.metabolicEquivalent = r.u8("metabolicEquivalent") * 0.1;
  if (bit(flags, IBD.ElapsedTime)) out.elapsedTime = r.u16("elapsedTime");
  if (bit(flags, IBD.RemainingTime)) out.remainingTime = r.u16("remainingTime");

  roundInPlace(out);
  return out;
}

/** Encoder, used by the simulator and tests. */
export function encodeIndoorBikeData(d: Omit<IndoorBikeData, "moreData"> & { moreData?: boolean }): Uint8Array {
  let flags = 0;
  const moreData = d.moreData ?? d.instantaneousSpeed === undefined;
  if (moreData) flags |= 1 << IBD.MoreData;
  if (d.averageSpeed !== undefined) flags |= 1 << IBD.AverageSpeed;
  if (d.instantaneousCadence !== undefined) flags |= 1 << IBD.InstantaneousCadence;
  if (d.averageCadence !== undefined) flags |= 1 << IBD.AverageCadence;
  if (d.totalDistance !== undefined) flags |= 1 << IBD.TotalDistance;
  if (d.resistanceLevel !== undefined) flags |= 1 << IBD.ResistanceLevel;
  if (d.instantaneousPower !== undefined) flags |= 1 << IBD.InstantaneousPower;
  if (d.averagePower !== undefined) flags |= 1 << IBD.AveragePower;
  const hasEnergy = d.totalEnergy !== undefined || d.energyPerHour !== undefined || d.energyPerMinute !== undefined;
  if (hasEnergy) flags |= 1 << IBD.ExpendedEnergy;
  if (d.heartRate !== undefined) flags |= 1 << IBD.HeartRate;
  if (d.metabolicEquivalent !== undefined) flags |= 1 << IBD.MetabolicEquivalent;
  if (d.elapsedTime !== undefined) flags |= 1 << IBD.ElapsedTime;
  if (d.remainingTime !== undefined) flags |= 1 << IBD.RemainingTime;

  const w = new ByteWriter().u16(flags);
  if (!moreData) w.u16(toFixed(d.instantaneousSpeed ?? 0, 0.01, 0, 0xffff));
  if (d.averageSpeed !== undefined) w.u16(toFixed(d.averageSpeed, 0.01, 0, 0xffff));
  if (d.instantaneousCadence !== undefined) w.u16(toFixed(d.instantaneousCadence, 0.5, 0, 0xffff));
  if (d.averageCadence !== undefined) w.u16(toFixed(d.averageCadence, 0.5, 0, 0xffff));
  if (d.totalDistance !== undefined) w.u24(toFixed(d.totalDistance, 1, 0, 0xffffff));
  if (d.resistanceLevel !== undefined) w.s16(toFixed(d.resistanceLevel, 1, -0x8000, 0x7fff));
  if (d.instantaneousPower !== undefined) w.s16(toFixed(d.instantaneousPower, 1, -0x8000, 0x7fff));
  if (d.averagePower !== undefined) w.s16(toFixed(d.averagePower, 1, -0x8000, 0x7fff));
  if (hasEnergy) {
    w.u16(d.totalEnergy === undefined ? 0xffff : toFixed(d.totalEnergy, 1, 0, 0xfffe));
    w.u16(d.energyPerHour === undefined ? 0xffff : toFixed(d.energyPerHour, 1, 0, 0xfffe));
    w.u8(d.energyPerMinute === undefined ? 0xff : toFixed(d.energyPerMinute, 1, 0, 0xfe));
  }
  if (d.heartRate !== undefined) w.u8(toFixed(d.heartRate, 1, 0, 0xff));
  if (d.metabolicEquivalent !== undefined) w.u8(toFixed(d.metabolicEquivalent, 0.1, 0, 0xff));
  if (d.elapsedTime !== undefined) w.u16(toFixed(d.elapsedTime, 1, 0, 0xffff));
  if (d.remainingTime !== undefined) w.u16(toFixed(d.remainingTime, 1, 0, 0xffff));
  return w.toBytes();
}

/* ------------------------------------------------------------------ */
/* 0x2AD3 Training Status                                               */
/* ------------------------------------------------------------------ */

export const TrainingStatusCode = {
  Other: 0x00,
  Idle: 0x01,
  WarmingUp: 0x02,
  LowIntensityInterval: 0x03,
  HighIntensityInterval: 0x04,
  RecoveryInterval: 0x05,
  Isometric: 0x06,
  HeartRateControl: 0x07,
  FitnessTest: 0x08,
  SpeedOutsideControlRegionLow: 0x09,
  SpeedOutsideControlRegionHigh: 0x0a,
  CoolDown: 0x0b,
  WattControl: 0x0c,
  ManualMode: 0x0d,
  PreWorkout: 0x0e,
  PostWorkout: 0x0f,
} as const;

export interface TrainingStatus {
  status: number;
  statusName: string;
  text?: string;
}

const TRAINING_STATUS_NAMES = Object.fromEntries(
  Object.entries(TrainingStatusCode).map(([k, v]) => [v, k]),
) as Record<number, string>;

export function decodeTrainingStatus(data: DataView): TrainingStatus {
  const r = new ByteReader(data);
  const flags = r.u8("flags");
  const status = r.u8("trainingStatus");
  const out: TrainingStatus = { status, statusName: TRAINING_STATUS_NAMES[status] ?? "Reserved" };
  if (bit(flags, 0) && r.remaining > 0) out.text = r.utf8();
  return out;
}

/* ------------------------------------------------------------------ */
/* Supported range characteristics (0x2AD4 – 0x2AD8)                    */
/* ------------------------------------------------------------------ */

export interface Range {
  min: number;
  max: number;
  increment: number;
}

const round = (value: number, decimals = 3) => {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
};

/** 0x2AD4: km/h, resolution 0.01 */
export function decodeSupportedSpeedRange(data: DataView): Range {
  const r = new ByteReader(data);
  return { min: round(r.u16() * 0.01), max: round(r.u16() * 0.01), increment: round(r.u16() * 0.01) };
}

/** 0x2AD5: percent, resolution 0.1 */
export function decodeSupportedInclinationRange(data: DataView): Range {
  const r = new ByteReader(data);
  return { min: round(r.s16() * 0.1), max: round(r.s16() * 0.1), increment: round(r.u16() * 0.1) };
}

/** 0x2AD6: unitless, resolution 0.1 */
export function decodeSupportedResistanceLevelRange(data: DataView): Range {
  const r = new ByteReader(data);
  return { min: round(r.s16() * 0.1), max: round(r.s16() * 0.1), increment: round(r.u16() * 0.1) };
}

/** 0x2AD7: bpm */
export function decodeSupportedHeartRateRange(data: DataView): Range {
  const r = new ByteReader(data);
  return { min: r.u8(), max: r.u8(), increment: r.u8() };
}

/** 0x2AD8: watts */
export function decodeSupportedPowerRange(data: DataView): Range {
  const r = new ByteReader(data);
  return { min: r.s16(), max: r.s16(), increment: r.u16() };
}

export function encodeSupportedPowerRange(range: Range): Uint8Array {
  return new ByteWriter().s16(range.min).s16(range.max).u16(range.increment).toBytes();
}

export function encodeSupportedResistanceLevelRange(range: Range): Uint8Array {
  return new ByteWriter()
    .s16(toFixed(range.min, 0.1, -0x8000, 0x7fff))
    .s16(toFixed(range.max, 0.1, -0x8000, 0x7fff))
    .u16(toFixed(range.increment, 0.1, 0, 0xffff))
    .toBytes();
}

/* ------------------------------------------------------------------ */
/* 0x2AD9 Fitness Machine Control Point                                 */
/* ------------------------------------------------------------------ */

export const ControlOpCode = {
  RequestControl: 0x00,
  Reset: 0x01,
  SetTargetSpeed: 0x02,
  SetTargetInclination: 0x03,
  SetTargetResistanceLevel: 0x04,
  SetTargetPower: 0x05,
  SetTargetHeartRate: 0x06,
  StartOrResume: 0x07,
  StopOrPause: 0x08,
  SetIndoorBikeSimulation: 0x11,
  SetWheelCircumference: 0x12,
  SpinDownControl: 0x13,
  SetTargetedCadence: 0x14,
  ResponseCode: 0x80,
} as const;
export type ControlOpCode = (typeof ControlOpCode)[keyof typeof ControlOpCode];

export const ResultCode = {
  Success: 0x01,
  OpCodeNotSupported: 0x02,
  InvalidParameter: 0x03,
  OperationFailed: 0x04,
  ControlNotPermitted: 0x05,
} as const;
export type ResultCode = (typeof ResultCode)[keyof typeof ResultCode];

const RESULT_NAMES = Object.fromEntries(Object.entries(ResultCode).map(([k, v]) => [v, k])) as Record<number, string>;
const OPCODE_NAMES = Object.fromEntries(Object.entries(ControlOpCode).map(([k, v]) => [v, k])) as Record<number, string>;

export function resultCodeName(code: number): string {
  return RESULT_NAMES[code] ?? `Reserved(0x${code.toString(16)})`;
}

export function opCodeName(code: number): string {
  return OPCODE_NAMES[code] ?? `Unknown(0x${code.toString(16)})`;
}

export interface IndoorBikeSimulation {
  /** m/s, positive = headwind. Resolution 0.001. */
  windSpeed: number;
  /** percent, e.g. 4.5 for 4.5 %. Resolution 0.01. */
  grade: number;
  /** Coefficient of rolling resistance (Crr), e.g. 0.004. Resolution 0.0001. */
  crr: number;
  /** Wind resistance coefficient (CdA * air density / 2 in kg/m), e.g. 0.51. Resolution 0.01. */
  cw: number;
}

/** Encoders for every control point request. Values are clamped to the representable range. */
export const ControlPoint = {
  requestControl: () => Uint8Array.of(ControlOpCode.RequestControl),
  reset: () => Uint8Array.of(ControlOpCode.Reset),
  /** km/h */
  setTargetSpeed: (kmh: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetSpeed).u16(toFixed(kmh, 0.01, 0, 0xffff)).toBytes(),
  /** percent */
  setTargetInclination: (percent: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetInclination).s16(toFixed(percent, 0.1, -0x8000, 0x7fff)).toBytes(),
  /**
   * Unitless, resolution 0.1. FTMS 1.0 defines the parameter as UINT8, which is what
   * deployed trainers implement, so the useful range is 0 – 25.5.
   */
  setTargetResistanceLevel: (level: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetResistanceLevel).u8(toFixed(level, 0.1, 0, 0xff)).toBytes(),
  /** watts (ERG mode) */
  setTargetPower: (watts: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetPower).s16(toFixed(watts, 1, -0x8000, 0x7fff)).toBytes(),
  /** bpm */
  setTargetHeartRate: (bpm: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetHeartRate).u8(toFixed(bpm, 1, 0, 0xff)).toBytes(),
  startOrResume: () => Uint8Array.of(ControlOpCode.StartOrResume),
  stop: () => Uint8Array.of(ControlOpCode.StopOrPause, 0x01),
  pause: () => Uint8Array.of(ControlOpCode.StopOrPause, 0x02),
  setIndoorBikeSimulation: (p: IndoorBikeSimulation) =>
    new ByteWriter()
      .u8(ControlOpCode.SetIndoorBikeSimulation)
      .s16(toFixed(p.windSpeed, 0.001, -0x8000, 0x7fff))
      .s16(toFixed(p.grade, 0.01, -0x8000, 0x7fff))
      .u8(toFixed(p.crr, 0.0001, 0, 0xff))
      .u8(toFixed(p.cw, 0.01, 0, 0xff))
      .toBytes(),
  /** millimetres, resolution 0.1 */
  setWheelCircumference: (mm: number) =>
    new ByteWriter().u8(ControlOpCode.SetWheelCircumference).u16(toFixed(mm, 0.1, 0, 0xffff)).toBytes(),
  spinDown: (action: "start" | "ignore") =>
    Uint8Array.of(ControlOpCode.SpinDownControl, action === "start" ? 0x01 : 0x02),
  /** rpm, resolution 0.5 */
  setTargetedCadence: (rpm: number) =>
    new ByteWriter().u8(ControlOpCode.SetTargetedCadence).u16(toFixed(rpm, 0.5, 0, 0xffff)).toBytes(),
} as const;

export interface ControlPointResponse {
  requestOpCode: number;
  resultCode: number;
  ok: boolean;
  /** Response parameter bytes (e.g. spin-down target speeds). */
  parameter: Uint8Array;
  /** Present for a successful spin-down start: target speed low/high in km/h. */
  spinDown?: { targetSpeedLow: number; targetSpeedHigh: number };
}

export function decodeControlPointResponse(data: DataView): ControlPointResponse {
  const r = new ByteReader(data);
  const op = r.u8("responseOpCode");
  if (op !== ControlOpCode.ResponseCode) {
    throw new DecodeError(`Not a control point response (op code 0x${op.toString(16)})`);
  }
  const requestOpCode = r.u8("requestOpCode");
  const resultCode = r.u8("resultCode");
  const parameter = new Uint8Array(data.buffer, data.byteOffset + r.position, r.remaining).slice();
  const out: ControlPointResponse = { requestOpCode, resultCode, ok: resultCode === ResultCode.Success, parameter };
  if (requestOpCode === ControlOpCode.SpinDownControl && out.ok && parameter.length >= 4) {
    out.spinDown = { targetSpeedLow: r.u16() * 0.01, targetSpeedHigh: r.u16() * 0.01 };
  }
  return out;
}

export function encodeControlPointResponse(requestOpCode: number, resultCode: number): Uint8Array {
  return Uint8Array.of(ControlOpCode.ResponseCode, requestOpCode, resultCode);
}

/** Decodes a control point request (simulator side). */
export type ControlPointRequest =
  | { op: "requestControl" }
  | { op: "reset" }
  | { op: "setTargetSpeed"; kmh: number }
  | { op: "setTargetInclination"; percent: number }
  | { op: "setTargetResistanceLevel"; level: number }
  | { op: "setTargetPower"; watts: number }
  | { op: "setTargetHeartRate"; bpm: number }
  | { op: "startOrResume" }
  | { op: "stopOrPause"; action: "stop" | "pause" }
  | { op: "setIndoorBikeSimulation"; params: IndoorBikeSimulation }
  | { op: "setWheelCircumference"; mm: number }
  | { op: "spinDownControl"; action: "start" | "ignore" }
  | { op: "setTargetedCadence"; rpm: number }
  | { op: "unknown"; opCode: number };

export function decodeControlPointRequest(data: DataView): { opCode: number; request: ControlPointRequest } {
  const r = new ByteReader(data);
  const opCode = r.u8("opCode");
  const req = ((): ControlPointRequest => {
    switch (opCode) {
      case ControlOpCode.RequestControl:
        return { op: "requestControl" };
      case ControlOpCode.Reset:
        return { op: "reset" };
      case ControlOpCode.SetTargetSpeed:
        return { op: "setTargetSpeed", kmh: round(r.u16() * 0.01) };
      case ControlOpCode.SetTargetInclination:
        return { op: "setTargetInclination", percent: round(r.s16() * 0.1) };
      case ControlOpCode.SetTargetResistanceLevel:
        return { op: "setTargetResistanceLevel", level: round(r.u8() * 0.1) };
      case ControlOpCode.SetTargetPower:
        return { op: "setTargetPower", watts: r.s16() };
      case ControlOpCode.SetTargetHeartRate:
        return { op: "setTargetHeartRate", bpm: r.u8() };
      case ControlOpCode.StartOrResume:
        return { op: "startOrResume" };
      case ControlOpCode.StopOrPause:
        return { op: "stopOrPause", action: r.u8() === 0x02 ? "pause" : "stop" };
      case ControlOpCode.SetIndoorBikeSimulation:
        return {
          op: "setIndoorBikeSimulation",
          params: {
            windSpeed: round(r.s16() * 0.001),
            grade: round(r.s16() * 0.01),
            crr: round(r.u8() * 0.0001, 4),
            cw: round(r.u8() * 0.01),
          },
        };
      case ControlOpCode.SetWheelCircumference:
        return { op: "setWheelCircumference", mm: round(r.u16() * 0.1) };
      case ControlOpCode.SpinDownControl:
        return { op: "spinDownControl", action: r.u8() === 0x01 ? "start" : "ignore" };
      case ControlOpCode.SetTargetedCadence:
        return { op: "setTargetedCadence", rpm: round(r.u16() * 0.5) };
      default:
        return { op: "unknown", opCode };
    }
  })();
  return { opCode, request: req };
}

/* ------------------------------------------------------------------ */
/* 0x2ADA Fitness Machine Status                                        */
/* ------------------------------------------------------------------ */

export const MachineStatusOpCode = {
  Reset: 0x01,
  StoppedOrPausedByUser: 0x02,
  StoppedBySafetyKey: 0x03,
  StartedOrResumedByUser: 0x04,
  TargetSpeedChanged: 0x05,
  TargetInclineChanged: 0x06,
  TargetResistanceLevelChanged: 0x07,
  TargetPowerChanged: 0x08,
  TargetHeartRateChanged: 0x09,
  TargetedExpendedEnergyChanged: 0x0a,
  TargetedNumberOfStepsChanged: 0x0b,
  TargetedNumberOfStridesChanged: 0x0c,
  TargetedDistanceChanged: 0x0d,
  TargetedTrainingTimeChanged: 0x0e,
  TargetedTimeInTwoHeartRateZonesChanged: 0x0f,
  TargetedTimeInThreeHeartRateZonesChanged: 0x10,
  TargetedTimeInFiveHeartRateZonesChanged: 0x11,
  IndoorBikeSimulationParametersChanged: 0x12,
  WheelCircumferenceChanged: 0x13,
  SpinDownStatus: 0x14,
  TargetedCadenceChanged: 0x15,
  ControlPermissionLost: 0xff,
} as const;

export type MachineStatus =
  | { type: "reset" }
  | { type: "stoppedOrPausedByUser"; action: "stop" | "pause" }
  | { type: "stoppedBySafetyKey" }
  | { type: "startedOrResumedByUser" }
  | { type: "targetSpeedChanged"; kmh: number }
  | { type: "targetInclineChanged"; percent: number }
  | { type: "targetResistanceLevelChanged"; level: number }
  | { type: "targetPowerChanged"; watts: number }
  | { type: "targetHeartRateChanged"; bpm: number }
  | { type: "indoorBikeSimulationParametersChanged"; params: IndoorBikeSimulation }
  | { type: "wheelCircumferenceChanged"; mm: number }
  | { type: "spinDownStatus"; status: "requested" | "success" | "error" | "stopPedaling" | "unknown" }
  | { type: "targetedCadenceChanged"; rpm: number }
  | { type: "controlPermissionLost" }
  | { type: "other"; opCode: number; parameter: Uint8Array };

const SPIN_DOWN_STATUS = ["unknown", "requested", "success", "error", "stopPedaling"] as const;

export function decodeMachineStatus(data: DataView): MachineStatus {
  const r = new ByteReader(data);
  const op = r.u8("opCode");
  switch (op) {
    case MachineStatusOpCode.Reset:
      return { type: "reset" };
    case MachineStatusOpCode.StoppedOrPausedByUser:
      return { type: "stoppedOrPausedByUser", action: r.remaining && r.u8() === 0x02 ? "pause" : "stop" };
    case MachineStatusOpCode.StoppedBySafetyKey:
      return { type: "stoppedBySafetyKey" };
    case MachineStatusOpCode.StartedOrResumedByUser:
      return { type: "startedOrResumedByUser" };
    case MachineStatusOpCode.TargetSpeedChanged:
      return { type: "targetSpeedChanged", kmh: round(r.u16() * 0.01) };
    case MachineStatusOpCode.TargetInclineChanged:
      return { type: "targetInclineChanged", percent: round(r.s16() * 0.1) };
    case MachineStatusOpCode.TargetResistanceLevelChanged:
      return { type: "targetResistanceLevelChanged", level: round(r.u8() * 0.1) };
    case MachineStatusOpCode.TargetPowerChanged:
      return { type: "targetPowerChanged", watts: r.s16() };
    case MachineStatusOpCode.TargetHeartRateChanged:
      return { type: "targetHeartRateChanged", bpm: r.u8() };
    case MachineStatusOpCode.IndoorBikeSimulationParametersChanged:
      return {
        type: "indoorBikeSimulationParametersChanged",
        params: {
          windSpeed: round(r.s16() * 0.001),
          grade: round(r.s16() * 0.01),
          crr: round(r.u8() * 0.0001, 4),
          cw: round(r.u8() * 0.01),
        },
      };
    case MachineStatusOpCode.WheelCircumferenceChanged:
      return { type: "wheelCircumferenceChanged", mm: round(r.u16() * 0.1) };
    case MachineStatusOpCode.SpinDownStatus:
      return { type: "spinDownStatus", status: SPIN_DOWN_STATUS[r.u8()] ?? "unknown" };
    case MachineStatusOpCode.TargetedCadenceChanged:
      return { type: "targetedCadenceChanged", rpm: round(r.u16() * 0.5) };
    case MachineStatusOpCode.ControlPermissionLost:
      return { type: "controlPermissionLost" };
    default:
      return {
        type: "other",
        opCode: op,
        parameter: new Uint8Array(data.buffer, data.byteOffset + 1, data.byteLength - 1).slice(),
      };
  }
}

/* ------------------------------------------------------------------ */

function roundInPlace(obj: object): void {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "number") (obj as Record<string, number>)[k] = round(v, 2);
  }
}
