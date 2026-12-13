/**
 * Bluetooth SIG assigned numbers used by this library.
 * Internally every UUID is kept in canonical 128-bit lowercase form,
 * which is what Web Bluetooth expects. Transports convert as needed.
 */

const SIG_BASE_SUFFIX = "-0000-1000-8000-00805f9b34fb";

export function sigUuid(short: number): string {
  return `${short.toString(16).padStart(8, "0")}${SIG_BASE_SUFFIX}`;
}

/** Accepts 16-bit numbers, "2ad2", "0x2AD2", 32-hex without dashes, or full 128-bit strings. */
export function normalizeUuid(uuid: string | number): string {
  if (typeof uuid === "number") return sigUuid(uuid);
  let s = uuid.trim().toLowerCase();
  if (s.startsWith("0x")) s = s.slice(2);
  if (/^[0-9a-f]{4}$/.test(s) || /^[0-9a-f]{8}$/.test(s)) return sigUuid(parseInt(s, 16));
  if (/^[0-9a-f]{32}$/.test(s)) {
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)) return s;
  throw new TypeError(`Invalid Bluetooth UUID: ${uuid}`);
}

/** Short form ("2ad2") for SIG UUIDs, 32 hex chars otherwise. This is noble's format. */
export function compactUuid(uuid: string | number): string {
  const full = normalizeUuid(uuid);
  if (full.endsWith(SIG_BASE_SUFFIX) && full.startsWith("0000")) return full.slice(4, 8);
  if (full.endsWith(SIG_BASE_SUFFIX)) return full.slice(0, 8);
  return full.replaceAll("-", "");
}

export function sameUuid(a: string | number, b: string | number): boolean {
  return normalizeUuid(a) === normalizeUuid(b);
}

export const Services = {
  FitnessMachine: sigUuid(0x1826),
  HeartRate: sigUuid(0x180d),
  CyclingPower: sigUuid(0x1818),
  CyclingSpeedAndCadence: sigUuid(0x1816),
  RunningSpeedAndCadence: sigUuid(0x1814),
  Battery: sigUuid(0x180f),
  DeviceInformation: sigUuid(0x180a),
} as const;

export const Characteristics = {
  // Fitness Machine Service
  FitnessMachineFeature: sigUuid(0x2acc),
  TreadmillData: sigUuid(0x2acd),
  IndoorBikeData: sigUuid(0x2ad2),
  TrainingStatus: sigUuid(0x2ad3),
  SupportedSpeedRange: sigUuid(0x2ad4),
  SupportedInclinationRange: sigUuid(0x2ad5),
  SupportedResistanceLevelRange: sigUuid(0x2ad6),
  SupportedHeartRateRange: sigUuid(0x2ad7),
  SupportedPowerRange: sigUuid(0x2ad8),
  FitnessMachineControlPoint: sigUuid(0x2ad9),
  FitnessMachineStatus: sigUuid(0x2ada),
  // Heart Rate Service
  HeartRateMeasurement: sigUuid(0x2a37),
  BodySensorLocation: sigUuid(0x2a38),
  // Cycling Power Service
  CyclingPowerMeasurement: sigUuid(0x2a63),
  CyclingPowerFeature: sigUuid(0x2a65),
  // Cycling Speed and Cadence Service
  CscMeasurement: sigUuid(0x2a5b),
  CscFeature: sigUuid(0x2a5c),
  // Running Speed and Cadence Service
  RscMeasurement: sigUuid(0x2a53),
  // Battery Service
  BatteryLevel: sigUuid(0x2a19),
  // Device Information Service
  ManufacturerName: sigUuid(0x2a29),
  ModelNumber: sigUuid(0x2a24),
  SerialNumber: sigUuid(0x2a25),
  FirmwareRevision: sigUuid(0x2a26),
  HardwareRevision: sigUuid(0x2a27),
  SoftwareRevision: sigUuid(0x2a28),
} as const;
