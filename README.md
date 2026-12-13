# @veoluna/ftms

Talks to Bluetooth LE smart trainers and sensors. It reads power, cadence, speed and heart rate,
and drives the trainer's resistance (ERG and SIM modes) through the Fitness Machine Service (FTMS).

It runs in the browser over Web Bluetooth and in Node over noble. It also ships a simulated
trainer, so you can build and test without hardware.

```sh
npm i @veoluna/ftms
```

The types come with the package. TypeScript 5.7 or newer works with any `moduleResolution`; older
versions need `"skipLibCheck": true`, because the declarations use the generic `Uint8Array<ArrayBuffer>`.

The npm package ships compiled JavaScript with type declarations. Inside the Veoluna monorepo it is
the workspace package `@vc/ftms`, and Node 24+ and Vite run its TypeScript sources directly.

## Supported devices

| Service | Class | What you get |
| --- | --- | --- |
| Fitness Machine (0x1826) | `FitnessMachine` | Indoor Bike Data, ERG, SIM, resistance level, start/stop |
| Heart Rate (0x180D) | `HeartRateMonitor` | bpm, RR intervals, sensor contact |
| Cycling Power (0x1818) | `CyclingPowerMeter` | watts, plus cadence and speed from the crank and wheel data |
| Cycling Speed and Cadence (0x1816) | `SpeedCadenceSensor` | rpm, km/h |
| Running Speed and Cadence (0x1814) | `RunningSpeedCadenceSensor` | the raw measurement |

Battery (0x180F) and Device Information (0x180A) are read with `readBatteryLevel(device)` and
`readDeviceInformation(device)`.

Only bike trainers are supported on FTMS. A treadmill, rower or cross trainer connects, then
`FitnessMachine.connect` throws because it has no Indoor Bike Data characteristic.

## Usage

Pick a transport, then ask for a device:

```ts
import { FitnessMachine, HeartRateMonitor } from "@veoluna/ftms";
import { WebBluetoothAdapter } from "@veoluna/ftms/web";

const adapter = new WebBluetoothAdapter();

// Web Bluetooth only opens the device picker from a click or key press.
button.onclick = async () => {
  const trainer = await FitnessMachine.request(adapter);

  trainer.on("indoorBikeData", (d) => {
    console.log(d.instantaneousPower, "W", d.instantaneousCadence, "rpm");
  });

  await trainer.setTargetPower(220);        // ERG
  await trainer.setSimulation({ grade: 4.5 }); // SIM: the trainer computes the resistance
};
```

In Node, swap the adapter. noble is an optional peer dependency, loaded only when you scan:

```sh
npm i @abandonware/noble
```

```ts
import { NobleAdapter } from "@veoluna/ftms/noble";

const trainer = await FitnessMachine.request(new NobleAdapter(), { timeoutMs: 15_000 });
```

`request()` takes the same options on every transport: `namePrefix`, `deviceId` (noble only, to
reconnect to a known peripheral), `timeoutMs` (noble scan, default 30 s) and an `AbortSignal`.

### Events

`on()` returns a function that removes the listener.

| Event | Payload |
| --- | --- |
| `indoorBikeData` | latest snapshot, fields from multi-packet notifications merged, plus `receivedAt` |
| `status` | Fitness Machine Status (target changed, reset, spin-down...) |
| `trainingStatus` | Training Status |
| `controlResponse` | every control point response |
| `controlPermissionLost` | another app or the trainer took control |
| `disconnected` | |
| `error` | a packet that failed to decode, or a failed attempt to take control back; the connection stays up |

The sensors emit `data`, `disconnected` and `error`. Every device also keeps its last reading in `latest`.

### Units

Speed in km/h, distance in metres, power in watts, cadence in rpm, time in seconds. In
`setSimulation`, wind is in m/s (positive is a headwind), grade in percent (`4.5` means 4.5 %),
`crr` is the rolling resistance coefficient and `cw` is CdA × air density / 2 in kg/m.

## How control works

FTMS allows one control point command at a time: the trainer must answer one before the next
write. `FitnessMachine` handles that for you:

- Commands wait in a queue and go out one by one. Each one fails with a `ControlPointError` if the
  trainer refuses it, or after `commandTimeoutMs` (default 3000) without an answer.
- Targets replace each other while they wait. Call `setSimulation` on every frame and only the
  latest value is sent, so the queue never grows.
- You don't need to call `requestControl()`. Every command asks for control first if it doesn't
  have it yet.
- If the trainer drops control (another app connects, or you press a button on it), control is
  taken back and the command is retried once. Turn this off with `{ autoReclaimControl: false }`.
- Power, resistance and incline targets are clamped to the ranges the trainer advertises
  (`trainer.ranges`).
- `setSimulation` remembers the previous values, so `setSimulation({ grade: 3 })` keeps the wind,
  Crr and Cw already set. The defaults are no wind, 0 %, Crr 0.004 and Cw 0.51.

## Simulator

`@veoluna/ftms/sim` gives you an adapter backed by virtual devices. They speak the same bytes as real
hardware, so everything above runs unchanged.

```ts
import { SimulatedAdapter } from "@veoluna/ftms/sim";

const adapter = SimulatedAdapter.withDefaultDevices();
adapter.trainer.setRiderPower(180); // what the virtual legs push in SIM mode

const trainer = await FitnessMachine.request(adapter);
const hrm = await HeartRateMonitor.request(adapter); // heart rate follows the trainer's power
```

The virtual trainer runs a simple bike physics model and sends Indoor Bike Data every 250 ms. In
tests, pass `manualClock: true` and step time yourself:

```ts
const virtual = new VirtualTrainer({ manualClock: true });
const trainer = await FitnessMachine.request(new SimulatedAdapter([virtual]));

virtual.setRiderPower(250);
virtual.tick(1); // one second

virtual.revokeControl(); // as if another app took over
virtual.commandLog;      // every control point command it received
```

It supports ERG, SIM, resistance level, start, stop and reset. Incline, target speed, target heart
rate, target cadence and spin-down get "op code not supported", which is also what plenty of real
trainers answer.

## Decoding bytes yourself

The codecs are plain functions over `DataView` and don't need a connection. They're handy for
replaying a capture or writing your own device class:

```ts
import { decodeIndoorBikeData, ControlPoint, hex } from "@veoluna/ftms";

decodeIndoorBikeData(new DataView(packet.buffer));
hex(ControlPoint.setTargetPower(200)); // "05 c8 00"
```

`Services` and `Characteristics` hold the UUIDs. `normalizeUuid` accepts `0x2AD2`, `"2ad2"` or a
full 128-bit string.

## Another transport

Implement `BleAdapter`, `BleDevice`, `GattService` and `GattCharacteristic` from
[src/transport.ts](src/transport.ts) (about 40 lines of interfaces). The device classes only use
those, which is why the same code runs on Web Bluetooth, noble and the simulator.

## Tests

```sh
node --test test/
```

They run against the simulator and need no Bluetooth adapter.

## Publishing

```sh
npm run build                          # compiles to dist/ and writes dist/package.json
npm publish ./dist --access public
```

Publish `dist/`, never this folder: Node refuses to run `.ts` files from `node_modules`. Bump
`version` in `package.json` before each publish.

## Known limits

- Web Bluetooth only works in Chromium browsers (Chrome, Edge, Opera, Android Chrome), on https or
  localhost. Firefox and Safari don't have it.
- `WebBluetoothAdapter.getPermittedDevices()` (reconnect without the picker) is behind a Chrome
  flag on some versions.
- `startSpinDown()` only sends the start command. Watch `status` events for the result.
- Treadmill, rower and cross trainer data are not decoded.
