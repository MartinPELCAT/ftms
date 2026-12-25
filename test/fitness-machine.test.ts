import { test } from "node:test";
import assert from "node:assert/strict";
import { ControlPointError, CyclingPowerMeter, FitnessMachine, HeartRateMonitor, ResultCode, type IndoorBikeSnapshot } from "../src/index.ts";
import { SimulatedAdapter, VirtualPowerPedals, VirtualTrainer } from "../src/sim/index.ts";

async function setup(options: ConstructorParameters<typeof VirtualTrainer>[0] = {}) {
  const trainer = new VirtualTrainer({ manualClock: true, ...options });
  const adapter = new SimulatedAdapter([trainer]);
  const machine = await FitnessMachine.request(adapter, {}, { commandTimeoutMs: 300 });
  return { trainer, machine };
}

test("connects and reads features and ranges", async () => {
  const { machine } = await setup();
  assert.equal(machine.name, "Virtual Trainer");
  assert.equal(machine.features?.targetSettings.indoorBikeSimulation, true);
  assert.deepEqual(machine.ranges.power, { min: 0, max: 2000, increment: 1 });
  assert.deepEqual(machine.ranges.resistance, { min: 0, max: 20, increment: 1 });
  assert.equal(machine.canControl, true);
  await machine.disconnect();
});

test("streams indoor bike data", async () => {
  const { trainer, machine } = await setup();
  const samples: IndoorBikeSnapshot[] = [];
  machine.on("indoorBikeData", (d) => samples.push(d));
  trainer.setRiderPower(200);
  for (let i = 0; i < 8; i++) trainer.tick(0.25);
  assert.equal(samples.length, 8);
  const last = samples.at(-1)!;
  assert.equal(last.instantaneousPower, 200);
  assert.ok(last.instantaneousSpeed! > 0);
  assert.ok(last.instantaneousCadence! > 80);
  await machine.disconnect();
});

test("ERG and SIM commands request control first and reach the trainer", async () => {
  const { trainer, machine } = await setup();
  await machine.setTargetPower(5000); // clamped to supported range
  assert.equal(machine.hasControl, true);
  assert.equal(trainer.mode, "erg");
  assert.equal(trainer.targetPower, 2000);

  await machine.setSimulation({ grade: 6.5 });
  assert.equal(trainer.mode, "sim");
  assert.deepEqual(trainer.simulation, { windSpeed: 0, grade: 6.5, crr: 0.004, cw: 0.51 });
  assert.deepEqual(trainer.commandLog.map((c) => c.op), ["requestControl", "setTargetPower", "setIndoorBikeSimulation"]);
  await machine.disconnect();
});

test("rapid simulation updates are coalesced (latest wins)", async () => {
  const { trainer, machine } = await setup();
  await machine.requestControl();
  const calls = [1, 2, 3, 4, 5].map((g) => machine.setSimulation({ grade: g }));
  await Promise.all(calls);
  const simWrites = trainer.commandLog.filter((c) => c.op === "setIndoorBikeSimulation").length;
  assert.ok(simWrites <= 2, `expected coalescing, got ${simWrites} writes`);
  assert.equal(trainer.simulation.grade, 5);
  await machine.disconnect();
});

test("reclaims control after the trainer revokes it", async () => {
  const { trainer, machine } = await setup();
  await machine.setTargetPower(150);
  let lost = 0;
  machine.on("controlPermissionLost", () => lost++);
  trainer.revokeControl();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(lost, 1);
  assert.equal(trainer.controlGranted, true, "auto reclaimed");

  // Revoke silently: the next command gets ControlNotPermitted and is retried after re-requesting control.
  trainer.controlGranted = false;
  await machine.setTargetPower(180);
  assert.equal(trainer.targetPower, 180);
  await machine.disconnect();
});

test("unsupported op code rejects with ControlPointError", async () => {
  const { machine } = await setup();
  await assert.rejects(machine.setTargetInclination(3), (err: unknown) => {
    assert.ok(err instanceof ControlPointError);
    assert.equal(err.resultCode, ResultCode.OpCodeNotSupported);
    return true;
  });
  await machine.disconnect();
});

test("pending commands fail when the link drops", async () => {
  const { trainer, machine } = await setup();
  let disconnected = false;
  machine.on("disconnected", () => (disconnected = true));
  await machine.requestControl();
  const pending = machine.setTargetPower(100);
  await trainer.simulateLinkLoss();
  await assert.rejects(pending);
  assert.equal(disconnected, true);
  assert.equal(machine.hasControl, false);
});

test("heart rate monitor follows trainer power", async () => {
  const adapter = SimulatedAdapter.withDefaultDevices({ manualClock: true });
  const hrm = await HeartRateMonitor.request(adapter);
  const values: number[] = [];
  hrm.on("data", (m) => values.push(m.heartRate));
  adapter.hrm.tick(1);
  assert.equal(values.length, 1);
  assert.ok(values[0]! >= 60 && values[0]! < 200);
  assert.equal(await hrm.readBatteryLevel(), 87);
  await hrm.disconnect();
});

test("power meter: watts, and the cadence worked out from the crank's turns", async () => {
  const pedals = new VirtualPowerPedals(() => ({ power: 212, cadence: 85 }), { tickMs: 60_000 });
  const meter = await CyclingPowerMeter.connect(pedals);
  for (let i = 0; i < 12; i++) pedals.tick(0.5);
  assert.equal(meter.latest!.power, 212);
  assert.ok(Math.abs(meter.latest!.cadence! - 85) < 1, `cadence ${meter.latest!.cadence}`);
  await meter.disconnect();
});
