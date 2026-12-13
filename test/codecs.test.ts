import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ControlPoint,
  RevolutionRate,
  compactUuid,
  decodeControlPointRequest,
  decodeControlPointResponse,
  decodeCscMeasurement,
  decodeCyclingPowerMeasurement,
  decodeFitnessMachineFeature,
  decodeHeartRateMeasurement,
  decodeIndoorBikeData,
  decodeMachineStatus,
  decodeRscMeasurement,
  decodeSupportedPowerRange,
  decodeSupportedResistanceLevelRange,
  decodeTrainingStatus,
  encodeCyclingPowerMeasurement,
  encodeHeartRateMeasurement,
  encodeIndoorBikeData,
  normalizeUuid,
  toDataView,
  DecodeError,
} from "../src/index.ts";

const dv = (...bytes: number[]) => toDataView(Uint8Array.from(bytes));

test("uuid normalisation", () => {
  assert.equal(normalizeUuid("2AD2"), "00002ad2-0000-1000-8000-00805f9b34fb");
  assert.equal(normalizeUuid(0x1826), "00001826-0000-1000-8000-00805f9b34fb");
  assert.equal(normalizeUuid("0x180d"), "0000180d-0000-1000-8000-00805f9b34fb");
  assert.equal(compactUuid("00001826-0000-1000-8000-00805f9b34fb"), "1826");
  assert.equal(compactUuid("6e40000132b74f8baae1ba6d2a8c7e5d"), "6e40000132b74f8baae1ba6d2a8c7e5d");
  assert.throws(() => normalizeUuid("xyz"));
});

test("indoor bike data: speed + cadence + power (flags 0x0044)", () => {
  // speed 30.00 km/h = 3000 = 0x0BB8, cadence 90 rpm = 180 = 0xB4, power 250 W = 0xFA
  const d = decodeIndoorBikeData(dv(0x44, 0x00, 0xb8, 0x0b, 0xb4, 0x00, 0xfa, 0x00));
  assert.deepEqual(d, { moreData: false, instantaneousSpeed: 30, instantaneousCadence: 90, instantaneousPower: 250 });
});

test("indoor bike data: More Data bit means speed absent", () => {
  const d = decodeIndoorBikeData(dv(0x41, 0x00, 0x2c, 0x01));
  assert.equal(d.moreData, true);
  assert.equal(d.instantaneousSpeed, undefined);
  assert.equal(d.instantaneousPower, 300);
});

test("indoor bike data: negative power, distance, energy n/a, elapsed time", () => {
  const encoded = encodeIndoorBikeData({
    instantaneousSpeed: 12.34,
    totalDistance: 70000,
    instantaneousPower: -12,
    totalEnergy: 321,
    heartRate: 142,
    elapsedTime: 3601,
  });
  const d = decodeIndoorBikeData(toDataView(encoded));
  assert.deepEqual(d, {
    moreData: false,
    instantaneousSpeed: 12.34,
    totalDistance: 70000,
    instantaneousPower: -12,
    totalEnergy: 321,
    energyPerHour: undefined,
    energyPerMinute: undefined,
    heartRate: 142,
    elapsedTime: 3601,
  });
});

test("indoor bike data: truncated payload throws DecodeError", () => {
  assert.throws(() => decodeIndoorBikeData(dv(0x44, 0x00, 0xb8)), DecodeError);
});

test("fitness machine feature", () => {
  // machine: cadence(1) + power(14); target: power(3) + simulation(13)
  const f = decodeFitnessMachineFeature(dv(0x02, 0x40, 0x00, 0x00, 0x08, 0x20, 0x00, 0x00));
  assert.equal(f.machine.cadence, true);
  assert.equal(f.machine.powerMeasurement, true);
  assert.equal(f.machine.heartRateMeasurement, false);
  assert.equal(f.targetSettings.powerTarget, true);
  assert.equal(f.targetSettings.indoorBikeSimulation, true);
  assert.equal(f.targetSettings.resistanceTarget, false);
});

test("supported ranges apply resolution", () => {
  assert.deepEqual(decodeSupportedPowerRange(dv(0x00, 0x00, 0xd0, 0x07, 0x01, 0x00)), { min: 0, max: 2000, increment: 1 });
  assert.deepEqual(decodeSupportedResistanceLevelRange(dv(0x00, 0x00, 0xc8, 0x00, 0x0a, 0x00)), {
    min: 0,
    max: 20,
    increment: 1,
  });
});

test("control point encoders produce spec bytes", () => {
  assert.deepEqual([...ControlPoint.requestControl()], [0x00]);
  assert.deepEqual([...ControlPoint.setTargetPower(250)], [0x05, 0xfa, 0x00]);
  assert.deepEqual([...ControlPoint.stop()], [0x08, 0x01]);
  assert.deepEqual([...ControlPoint.pause()], [0x08, 0x02]);
  // wind 0 m/s, grade 4.5 % = 450 = 0x01C2, Crr 0.004 = 40 = 0x28, Cw 0.51 = 51 = 0x33
  assert.deepEqual([...ControlPoint.setIndoorBikeSimulation({ windSpeed: 0, grade: 4.5, crr: 0.004, cw: 0.51 })], [
    0x11, 0x00, 0x00, 0xc2, 0x01, 0x28, 0x33,
  ]);
  // negative grade and headwind 2.5 m/s = 2500 = 0x09C4; -3 % = -300 = 0xFED4
  assert.deepEqual([...ControlPoint.setIndoorBikeSimulation({ windSpeed: 2.5, grade: -3, crr: 0.004, cw: 0.51 })], [
    0x11, 0xc4, 0x09, 0xd4, 0xfe, 0x28, 0x33,
  ]);
  // grade is clamped, never throws
  assert.deepEqual([...ControlPoint.setIndoorBikeSimulation({ windSpeed: 0, grade: 900, crr: 0, cw: 0 })].slice(3, 5), [
    0xff, 0x7f,
  ]);
  assert.deepEqual([...ControlPoint.setTargetResistanceLevel(5.5)], [0x04, 55]);
  assert.deepEqual([...ControlPoint.setWheelCircumference(2105)], [0x12, 0x3a, 0x52]);
});

test("control point requests round-trip", () => {
  const { request } = decodeControlPointRequest(toDataView(ControlPoint.setIndoorBikeSimulation({ windSpeed: -1.2, grade: 7.25, crr: 0.005, cw: 0.6 })));
  assert.deepEqual(request, { op: "setIndoorBikeSimulation", params: { windSpeed: -1.2, grade: 7.25, crr: 0.005, cw: 0.6 } });
});

test("control point response", () => {
  const ok = decodeControlPointResponse(dv(0x80, 0x05, 0x01));
  assert.equal(ok.ok, true);
  assert.equal(ok.requestOpCode, 0x05);
  const denied = decodeControlPointResponse(dv(0x80, 0x11, 0x05));
  assert.equal(denied.ok, false);
  assert.equal(denied.resultCode, 0x05);
  assert.throws(() => decodeControlPointResponse(dv(0x05, 0x01)));
});

test("machine status", () => {
  assert.deepEqual(decodeMachineStatus(dv(0x08, 0xc8, 0x00)), { type: "targetPowerChanged", watts: 200 });
  assert.deepEqual(decodeMachineStatus(dv(0xff)), { type: "controlPermissionLost" });
  assert.deepEqual(decodeMachineStatus(dv(0x12, 0x00, 0x00, 0xc2, 0x01, 0x28, 0x33)), {
    type: "indoorBikeSimulationParametersChanged",
    params: { windSpeed: 0, grade: 4.5, crr: 0.004, cw: 0.51 },
  });
  assert.equal(decodeMachineStatus(dv(0x42, 0x01)).type, "other");
});

test("training status with string", () => {
  const text = [...new TextEncoder().encode("Warm up")];
  assert.deepEqual(decodeTrainingStatus(dv(0x01, 0x02, ...text)), { status: 2, statusName: "WarmingUp", text: "Warm up" });
});

test("heart rate measurement variants", () => {
  assert.deepEqual(decodeHeartRateMeasurement(dv(0x00, 72)), { heartRate: 72, rrIntervals: [] });
  // uint16 HR, contact supported+detected, energy, RR 1024 = 1000 ms
  const m = decodeHeartRateMeasurement(dv(0x1f, 0x2c, 0x01, 0x10, 0x00, 0x00, 0x04));
  assert.deepEqual(m, { heartRate: 300, sensorContact: true, energyExpended: 16, rrIntervals: [1000] });
  const rt = decodeHeartRateMeasurement(toDataView(encodeHeartRateMeasurement({ heartRate: 150, sensorContact: false, rrIntervals: [400, 410] })));
  assert.deepEqual(rt, { heartRate: 150, sensorContact: false, rrIntervals: [400, 410] });
});

test("cycling power measurement with crank data", () => {
  const m = decodeCyclingPowerMeasurement(
    toDataView(encodeCyclingPowerMeasurement({ instantaneousPower: 321, crank: { cumulativeRevolutions: 10, lastEventTime: 2048 } })),
  );
  assert.equal(m.instantaneousPower, 321);
  assert.deepEqual(m.crank, { cumulativeRevolutions: 10, lastEventTime: 2048 });
  assert.equal(m.wheel, undefined);
});

test("csc and rsc measurements", () => {
  assert.deepEqual(decodeCscMeasurement(dv(0x02, 0x05, 0x00, 0x00, 0x04)), {
    crank: { cumulativeRevolutions: 5, lastEventTime: 1024 },
  });
  const rsc = decodeRscMeasurement(dv(0x04, 0x00, 0x03, 170));
  assert.deepEqual(rsc, { instantaneousSpeed: 3, instantaneousCadence: 170, running: true });
});

test("revolution rate handles roll-over and stalls", () => {
  const r = new RevolutionRate(0x10000, 1024, 3000);
  r.update(65534, 65000, 0);
  // +3 revs (wrapping 65535 -> 1), +2048 ticks (wrapping) = 2 s => 90 rpm
  assert.equal(r.update(1, (65000 + 2048) % 0x10000, 2000), 90);
  assert.equal(r.update(1, (65000 + 2048) % 0x10000, 3000), 90, "no new event yet: keep rate");
  assert.equal(r.update(1, (65000 + 2048) % 0x10000, 6000), 0, "stalled: zero");
});
