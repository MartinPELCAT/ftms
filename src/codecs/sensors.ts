/**
 * Codecs for the non-FTMS sensor services: Heart Rate (0x180D), Cycling Power (0x1818),
 * Cycling Speed and Cadence (0x1816), Running Speed and Cadence (0x1814), Battery (0x180F).
 */
import { ByteReader, ByteWriter, bit, toFixed } from "../bytes.ts";

/* ------------------------------------------------------------------ */
/* 0x2A37 Heart Rate Measurement                                       */
/* ------------------------------------------------------------------ */

export interface HeartRateMeasurement {
  /** bpm */
  heartRate: number;
  /** undefined when the sensor does not support contact detection */
  sensorContact?: boolean;
  /** kJ */
  energyExpended?: number;
  /** RR intervals in milliseconds (most recent last). */
  rrIntervals: number[];
}

export function decodeHeartRateMeasurement(data: DataView): HeartRateMeasurement {
  const r = new ByteReader(data);
  const flags = r.u8("flags");
  const heartRate = bit(flags, 0) ? r.u16("heartRate") : r.u8("heartRate");
  const contactSupported = bit(flags, 2);
  const out: HeartRateMeasurement = { heartRate, rrIntervals: [] };
  if (contactSupported) out.sensorContact = bit(flags, 1);
  if (bit(flags, 3)) out.energyExpended = r.u16("energyExpended");
  if (bit(flags, 4)) {
    while (r.remaining >= 2) out.rrIntervals.push(Math.round((r.u16("rrInterval") / 1024) * 1000));
  }
  return out;
}

export function encodeHeartRateMeasurement(m: Omit<HeartRateMeasurement, "rrIntervals"> & { rrIntervals?: number[] }): Uint8Array {
  const wide = m.heartRate > 0xff;
  let flags = wide ? 1 : 0;
  if (m.sensorContact !== undefined) flags |= 1 << 2;
  if (m.sensorContact) flags |= 1 << 1;
  if (m.energyExpended !== undefined) flags |= 1 << 3;
  if (m.rrIntervals?.length) flags |= 1 << 4;
  const w = new ByteWriter().u8(flags);
  if (wide) w.u16(m.heartRate);
  else w.u8(m.heartRate);
  if (m.energyExpended !== undefined) w.u16(m.energyExpended);
  for (const rr of m.rrIntervals ?? []) w.u16(toFixed(rr / 1000, 1 / 1024, 0, 0xffff));
  return w.toBytes();
}

/* ------------------------------------------------------------------ */
/* Cumulative revolution counters → rate                               */
/* ------------------------------------------------------------------ */

/**
 * Converts (cumulative revolutions, last event time) pairs into a rate.
 * Handles counter roll-over and "no new event" packets, and reports 0 after a stall.
 */
export class RevolutionRate {
  private last: { revs: number; time: number; at: number } | undefined;
  private rate = 0;
  private readonly revModulo: number;
  private readonly ticksPerSecond: number;
  private readonly stallMs: number;

  /**
   * @param revModulo counter roll-over (2^16 for crank, 2^32 for wheel)
   * @param ticksPerSecond event time unit per second (1024 for CSC/crank, 2048 for CP wheel)
   * @param stallMs rate drops to 0 when no new revolution was seen for this long
   */
  constructor(revModulo: number, ticksPerSecond: number, stallMs = 3000) {
    this.revModulo = revModulo;
    this.ticksPerSecond = ticksPerSecond;
    this.stallMs = stallMs;
  }

  /** @returns revolutions per minute */
  update(revs: number, eventTime: number, now = Date.now()): number {
    const prev = this.last;
    if (!prev) {
      this.last = { revs, time: eventTime, at: now };
      return this.rate;
    }
    const dRevs = (revs - prev.revs + this.revModulo) % this.revModulo;
    const dTicks = (eventTime - prev.time + 0x10000) % 0x10000;
    if (dRevs === 0 || dTicks === 0) {
      if (now - prev.at > this.stallMs) this.rate = 0;
      return this.rate;
    }
    this.rate = (dRevs / (dTicks / this.ticksPerSecond)) * 60;
    this.last = { revs, time: eventTime, at: now };
    return this.rate;
  }

  reset(): void {
    this.last = undefined;
    this.rate = 0;
  }
}

/* ------------------------------------------------------------------ */
/* 0x2A63 Cycling Power Measurement                                    */
/* ------------------------------------------------------------------ */

export interface CyclingPowerMeasurement {
  /** watts */
  instantaneousPower: number;
  /** percent, with reference given by pedalPowerBalanceReference */
  pedalPowerBalance?: number;
  pedalPowerBalanceReference?: "left" | "unknown";
  /** Nm */
  accumulatedTorque?: number;
  wheel?: { cumulativeRevolutions: number; lastEventTime: number };
  crank?: { cumulativeRevolutions: number; lastEventTime: number };
  /** N */
  extremeForce?: { max: number; min: number };
  /** Nm */
  extremeTorque?: { max: number; min: number };
  /** degrees */
  extremeAngles?: { max: number; min: number };
  /** degrees */
  topDeadSpotAngle?: number;
  /** degrees */
  bottomDeadSpotAngle?: number;
  /** kJ */
  accumulatedEnergy?: number;
  offsetCompensationIndicator: boolean;
}

export function decodeCyclingPowerMeasurement(data: DataView): CyclingPowerMeasurement {
  const r = new ByteReader(data);
  const flags = r.u16("flags");
  const out: CyclingPowerMeasurement = {
    instantaneousPower: r.s16("instantaneousPower"),
    offsetCompensationIndicator: bit(flags, 12),
  };
  if (bit(flags, 0)) {
    out.pedalPowerBalance = r.u8("pedalPowerBalance") * 0.5;
    out.pedalPowerBalanceReference = bit(flags, 1) ? "left" : "unknown";
  }
  if (bit(flags, 2)) out.accumulatedTorque = r.u16("accumulatedTorque") / 32;
  if (bit(flags, 4)) {
    // Wheel event time is 1/2048 s in CPS (unlike CSC's 1/1024 s).
    out.wheel = { cumulativeRevolutions: r.u32("wheelRevs"), lastEventTime: r.u16("wheelEventTime") };
  }
  if (bit(flags, 5)) {
    out.crank = { cumulativeRevolutions: r.u16("crankRevs"), lastEventTime: r.u16("crankEventTime") };
  }
  if (bit(flags, 6)) out.extremeForce = { max: r.s16(), min: r.s16() };
  if (bit(flags, 7)) out.extremeTorque = { max: r.s16() / 32, min: r.s16() / 32 };
  if (bit(flags, 8)) {
    const packed = r.u24("extremeAngles");
    out.extremeAngles = { max: packed & 0xfff, min: (packed >> 12) & 0xfff };
  }
  if (bit(flags, 9)) out.topDeadSpotAngle = r.u16();
  if (bit(flags, 10)) out.bottomDeadSpotAngle = r.u16();
  if (bit(flags, 11)) out.accumulatedEnergy = r.u16();
  return out;
}

export function encodeCyclingPowerMeasurement(m: {
  instantaneousPower: number;
  crank?: { cumulativeRevolutions: number; lastEventTime: number };
  wheel?: { cumulativeRevolutions: number; lastEventTime: number };
}): Uint8Array {
  let flags = 0;
  if (m.wheel) flags |= 1 << 4;
  if (m.crank) flags |= 1 << 5;
  const w = new ByteWriter().u16(flags).s16(Math.round(m.instantaneousPower));
  if (m.wheel) w.u32(m.wheel.cumulativeRevolutions >>> 0).u16(m.wheel.lastEventTime & 0xffff);
  if (m.crank) w.u16(m.crank.cumulativeRevolutions & 0xffff).u16(m.crank.lastEventTime & 0xffff);
  return w.toBytes();
}

/* ------------------------------------------------------------------ */
/* 0x2A5B CSC Measurement                                              */
/* ------------------------------------------------------------------ */

export interface CscMeasurement {
  wheel?: { cumulativeRevolutions: number; lastEventTime: number };
  crank?: { cumulativeRevolutions: number; lastEventTime: number };
}

export function decodeCscMeasurement(data: DataView): CscMeasurement {
  const r = new ByteReader(data);
  const flags = r.u8("flags");
  const out: CscMeasurement = {};
  if (bit(flags, 0)) out.wheel = { cumulativeRevolutions: r.u32(), lastEventTime: r.u16() };
  if (bit(flags, 1)) out.crank = { cumulativeRevolutions: r.u16(), lastEventTime: r.u16() };
  return out;
}

export function encodeCscMeasurement(m: CscMeasurement): Uint8Array {
  const w = new ByteWriter().u8((m.wheel ? 1 : 0) | (m.crank ? 2 : 0));
  if (m.wheel) w.u32(m.wheel.cumulativeRevolutions >>> 0).u16(m.wheel.lastEventTime & 0xffff);
  if (m.crank) w.u16(m.crank.cumulativeRevolutions & 0xffff).u16(m.crank.lastEventTime & 0xffff);
  return w.toBytes();
}

/* ------------------------------------------------------------------ */
/* 0x2A53 RSC Measurement                                              */
/* ------------------------------------------------------------------ */

export interface RscMeasurement {
  /** m/s */
  instantaneousSpeed: number;
  /** steps per minute */
  instantaneousCadence: number;
  /** metres */
  instantaneousStrideLength?: number;
  /** metres */
  totalDistance?: number;
  running: boolean;
}

export function decodeRscMeasurement(data: DataView): RscMeasurement {
  const r = new ByteReader(data);
  const flags = r.u8("flags");
  const out: RscMeasurement = {
    instantaneousSpeed: r.u16("speed") / 256,
    instantaneousCadence: r.u8("cadence"),
    running: bit(flags, 2),
  };
  if (bit(flags, 0)) out.instantaneousStrideLength = r.u16("strideLength") / 100;
  if (bit(flags, 1)) out.totalDistance = r.u32("totalDistance") / 10;
  return out;
}

/* ------------------------------------------------------------------ */
/* 0x2A19 Battery Level                                                */
/* ------------------------------------------------------------------ */

/** percent 0 – 100 */
export function decodeBatteryLevel(data: DataView): number {
  return new ByteReader(data).u8("batteryLevel");
}

export function decodeUtf8(data: DataView): string {
  return new ByteReader(data).utf8().replace(/\0+$/, "");
}
