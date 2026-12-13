import { BleError, type BleAdapter, type BleDevice, type RequestDeviceOptions } from "../transport.ts";
import { normalizeUuid } from "../uuids.ts";
import type { VirtualDevice } from "./gatt.ts";
import { VirtualHeartRateMonitor, VirtualTrainer } from "./VirtualTrainer.ts";

export { VirtualDevice, VirtualCharacteristic, VirtualService } from "./gatt.ts";
export { VirtualTrainer, VirtualHeartRateMonitor, type TrainerMode, type VirtualTrainerOptions } from "./VirtualTrainer.ts";

/**
 * A BleAdapter backed by virtual devices. requestDevice() resolves to the first
 * registered device advertising one of the requested services.
 */
export class SimulatedAdapter implements BleAdapter {
  readonly kind = "simulator" as const;
  readonly devices: VirtualDevice[];

  constructor(devices: VirtualDevice[]) {
    this.devices = devices;
  }

  /** A trainer plus a heart-rate strap that follows the trainer's power. */
  static withDefaultDevices(options: { manualClock?: boolean } = {}): SimulatedAdapter & { trainer: VirtualTrainer; hrm: VirtualHeartRateMonitor } {
    const trainer = new VirtualTrainer({ manualClock: options.manualClock });
    const hrm = new VirtualHeartRateMonitor(() => trainer.power);
    return Object.assign(new SimulatedAdapter([trainer, hrm]), { trainer, hrm });
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async requestDevice(options: RequestDeviceOptions): Promise<BleDevice> {
    const wanted = options.services.map((s) => normalizeUuid(s));
    const match = this.devices.find(
      (d) =>
        (options.deviceId ? d.id === options.deviceId : true) &&
        d.advertisedServices.some((s) => wanted.includes(s)) &&
        (!options.namePrefix || d.name.startsWith(options.namePrefix)),
    );
    if (!match) throw new BleError("No simulated device matches the request");
    return match;
  }
}
