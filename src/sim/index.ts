import { BleError, type BleAdapter, type BleDevice, type RequestDeviceOptions } from "../transport.ts";
import { normalizeUuid } from "../uuids.ts";
import type { VirtualDevice } from "./gatt.ts";
import { VirtualHeartRateMonitor, VirtualPowerPedals, VirtualTrainer } from "./VirtualTrainer.ts";

export { VirtualDevice, VirtualCharacteristic, VirtualService } from "./gatt.ts";
export { VirtualTrainer, VirtualHeartRateMonitor, VirtualPowerPedals, type TrainerMode, type VirtualTrainerOptions } from "./VirtualTrainer.ts";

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

  /** A trainer, a heart-rate strap that follows its power, and pedals that read what reaches it before the chain's losses. */
  static withDefaultDevices(options: { manualClock?: boolean } = {}): SimulatedAdapter & { trainer: VirtualTrainer; hrm: VirtualHeartRateMonitor; pedals: VirtualPowerPedals } {
    const trainer = new VirtualTrainer({ manualClock: options.manualClock });
    const hrm = new VirtualHeartRateMonitor(() => trainer.power);
    const pedals = new VirtualPowerPedals(() => ({ power: trainer.power / 0.975, cadence: trainer.riderPower > 0 ? trainer.riderCadence : 0 }));
    return Object.assign(new SimulatedAdapter([trainer, hrm, pedals]), { trainer, hrm, pedals });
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
