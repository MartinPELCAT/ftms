/**
 * Little-endian byte helpers shared by every GATT codec.
 * Bluetooth SIG characteristics are always little-endian.
 */

export class ByteReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(data: DataView | Uint8Array | ArrayBuffer) {
    if (data instanceof DataView) this.view = data;
    else if (data instanceof ArrayBuffer) this.view = new DataView(data);
    else this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.view.byteLength - this.offset;
  }

  private ensure(size: number, field: string): void {
    if (this.offset + size > this.view.byteLength) {
      throw new DecodeError(
        `Truncated payload: need ${size} byte(s) for "${field}" at offset ${this.offset}, length is ${this.view.byteLength}`,
      );
    }
  }

  u8(field = "uint8"): number {
    this.ensure(1, field);
    return this.view.getUint8(this.offset++);
  }

  s8(field = "sint8"): number {
    this.ensure(1, field);
    return this.view.getInt8(this.offset++);
  }

  u16(field = "uint16"): number {
    this.ensure(2, field);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  s16(field = "sint16"): number {
    this.ensure(2, field);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u24(field = "uint24"): number {
    this.ensure(3, field);
    const v =
      this.view.getUint8(this.offset) |
      (this.view.getUint8(this.offset + 1) << 8) |
      (this.view.getUint8(this.offset + 2) << 16);
    this.offset += 3;
    return v >>> 0;
  }

  u32(field = "uint32"): number {
    this.ensure(4, field);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  /** Reads the rest of the payload as UTF-8 (GATT "utf8s" fields are always last). */
  utf8(): string {
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, this.remaining);
    this.offset = this.view.byteLength;
    return bytes.length === 0 ? "" : new TextDecoder().decode(bytes);
  }
}

export class ByteWriter {
  private readonly bytes: number[] = [];

  u8(value: number): this {
    assertInt(value, 0, 0xff, "uint8");
    this.bytes.push(value);
    return this;
  }

  s16(value: number): this {
    assertInt(value, -0x8000, 0x7fff, "sint16");
    const v = value & 0xffff;
    this.bytes.push(v & 0xff, v >> 8);
    return this;
  }

  u16(value: number): this {
    assertInt(value, 0, 0xffff, "uint16");
    this.bytes.push(value & 0xff, value >> 8);
    return this;
  }

  u24(value: number): this {
    assertInt(value, 0, 0xffffff, "uint24");
    this.bytes.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff);
    return this;
  }

  u32(value: number): this {
    assertInt(value, 0, 0xffffffff, "uint32");
    this.bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
    return this;
  }

  toBytes(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

export class DecodeError extends Error {
  override name = "DecodeError";
}

export class EncodeError extends RangeError {
  override name = "EncodeError";
}

function assertInt(value: number, min: number, max: number, type: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new EncodeError(`Value ${value} is out of range for ${type} [${min}, ${max}]`);
  }
}

/** Scale a physical value to its integer wire representation, clamped to the type range. */
export function toFixed(value: number, resolution: number, min: number, max: number): number {
  if (!Number.isFinite(value)) throw new EncodeError(`Cannot encode non-finite value ${value}`);
  return Math.min(max, Math.max(min, Math.round(value / resolution)));
}

export function bit(flags: number, index: number): boolean {
  return ((flags >>> index) & 1) === 1;
}

export function toDataView(data: DataView | Uint8Array | ArrayBuffer): DataView {
  if (data instanceof DataView) return data;
  if (data instanceof ArrayBuffer) return new DataView(data);
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

export function hex(data: DataView | Uint8Array): string {
  const u8 = data instanceof DataView ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data;
  return Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join(" ");
}
