import { decodeBatteryLevel, decodeUtf8 } from "../codecs/sensors.ts";
import { Characteristics, Services, normalizeUuid } from "../uuids.ts";
import type { BleDevice, GattCharacteristic, GattService } from "../transport.ts";

export async function requireService(device: BleDevice, uuid: string): Promise<GattService> {
  const service = await device.getService(normalizeUuid(uuid));
  if (!service) throw new Error(`Device ${device.name ?? device.id} does not expose service ${uuid}`);
  return service;
}

export async function optionalCharacteristic(
  service: GattService | undefined,
  uuid: string,
): Promise<GattCharacteristic | undefined> {
  if (!service) return undefined;
  try {
    return await service.getCharacteristic(normalizeUuid(uuid));
  } catch {
    return undefined;
  }
}

export async function requireCharacteristic(service: GattService, uuid: string): Promise<GattCharacteristic> {
  const c = await optionalCharacteristic(service, uuid);
  if (!c) throw new Error(`Service ${service.uuid} does not expose characteristic ${uuid}`);
  return c;
}

export async function readOptional<T>(
  service: GattService | undefined,
  uuid: string,
  decode: (d: DataView) => T,
): Promise<T | undefined> {
  const c = await optionalCharacteristic(service, uuid);
  if (!c?.properties.read) return undefined;
  try {
    return decode(await c.read());
  } catch {
    return undefined;
  }
}

async function tryService(device: BleDevice, uuid: string): Promise<GattService | undefined> {
  try {
    return await device.getService(uuid);
  } catch {
    // Web Bluetooth throws SecurityError when the service was not declared in optionalServices.
    return undefined;
  }
}

export interface DeviceInformation {
  manufacturer?: string;
  model?: string;
  serialNumber?: string;
  firmware?: string;
  hardware?: string;
  software?: string;
}

/** Reads the Device Information Service, when present and declared. */
export async function readDeviceInformation(device: BleDevice): Promise<DeviceInformation> {
  const dis = await tryService(device, Services.DeviceInformation);
  if (!dis) return {};
  const [manufacturer, model, serialNumber, firmware, hardware, software] = await Promise.all([
    readOptional(dis, Characteristics.ManufacturerName, decodeUtf8),
    readOptional(dis, Characteristics.ModelNumber, decodeUtf8),
    readOptional(dis, Characteristics.SerialNumber, decodeUtf8),
    readOptional(dis, Characteristics.FirmwareRevision, decodeUtf8),
    readOptional(dis, Characteristics.HardwareRevision, decodeUtf8),
    readOptional(dis, Characteristics.SoftwareRevision, decodeUtf8),
  ]);
  return { manufacturer, model, serialNumber, firmware, hardware, software };
}

/** Battery level in percent, or undefined when the device has no Battery Service. */
export async function readBatteryLevel(device: BleDevice): Promise<number | undefined> {
  return readOptional(await tryService(device, Services.Battery), Characteristics.BatteryLevel, decodeBatteryLevel);
}
