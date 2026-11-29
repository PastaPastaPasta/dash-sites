import { ChainError } from './wire.js';

const MAX_DEPTH = 16;
/** Bytes of the argument that follows an initial byte with additional info 24 to 27. */
const ARGUMENT_SIZE: Record<number, number> = { 24: 1, 25: 2, 26: 4, 27: 8 };

/** The input ends inside an item: the rest has not arrived yet, or never will. */
class Truncated extends ChainError {}

function decoder(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder('utf-8', { fatal: true });
  let offset = 0;
  const need = (n: number): void => {
    if (offset + n > bytes.length) throw new Truncated('truncated CBOR');
  };
  const argument = (info: number): number => {
    if (info < 24) return info;
    const size = ARGUMENT_SIZE[info];
    if (size === undefined) throw new ChainError('indefinite or reserved CBOR length');
    need(size);
    let value: number;
    if (size === 1) value = view.getUint8(offset);
    else if (size === 2) value = view.getUint16(offset);
    else if (size === 4) value = view.getUint32(offset);
    else {
      const big = view.getBigUint64(offset);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new ChainError('CBOR integer too large');
      value = Number(big);
    }
    offset += size;
    return value;
  };
  const item = (depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new ChainError('CBOR nested too deeply');
    need(1);
    const initial = bytes[offset++] as number;
    const major = initial >> 5;
    const info = initial & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22 || info === 23) return null;
      if (info === 25) {
        need(2);
        const half = view.getUint16(offset);
        offset += 2;
        const exponent = (half >> 10) & 31;
        const fraction = half & 1023;
        const sign = half & 0x8000 ? -1 : 1;
        if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
        if (exponent === 31) return fraction ? NaN : sign * Infinity;
        return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
      }
      if (info === 26) {
        need(4);
        const value = view.getFloat32(offset);
        offset += 4;
        return value;
      }
      if (info === 27) {
        need(8);
        const value = view.getFloat64(offset);
        offset += 8;
        return value;
      }
      throw new ChainError('unsupported CBOR simple value');
    }
    const value = argument(info);
    switch (major) {
      case 0:
        return value;
      case 1:
        return -1 - value;
      case 2:
      case 3: {
        need(value);
        const slice = bytes.subarray(offset, offset + value);
        offset += value;
        return major === 2 ? slice : text.decode(slice);
      }
      case 4: {
        if (value > bytes.length - offset) throw new Truncated('CBOR array longer than its input');
        const out: unknown[] = [];
        for (let i = 0; i < value; i++) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        if (value > bytes.length - offset) throw new Truncated('CBOR map longer than its input');
        const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        for (let i = 0; i < value; i++) {
          const key = item(depth + 1);
          if (typeof key !== 'string') throw new ChainError('CBOR map key is not a string');
          if (key in out) throw new ChainError(`CBOR map repeats the key ${key}`);
          out[key] = item(depth + 1);
        }
        return out;
      }
      default:
        throw new ChainError('unsupported CBOR tag');
    }
  };
  /** The entries of a top-level map, in order, until `wanted` are all read. */
  const mapHead = (wanted: readonly string[]): Record<string, unknown> => {
    need(1);
    const initial = bytes[offset++] as number;
    if (initial >> 5 !== 5) throw new ChainError('CBOR is not a map');
    const count = argument(initial & 31);
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (let i = 0; i < count && !wanted.every((key) => key in out); i++) {
      const key = item(1);
      if (typeof key !== 'string') throw new ChainError('CBOR map key is not a string');
      if (key in out) throw new ChainError(`CBOR map repeats the key ${key}`);
      out[key] = item(1);
    }
    return out;
  };
  return { item, mapHead, done: () => offset === bytes.length };
}

/** Decodes the CBOR DAPI wraps Core's JSON answers in: maps, arrays, strings, numbers, booleans, null. */
export function decodeCbor(bytes: Uint8Array): unknown {
  const reader = decoder(bytes);
  const result = reader.item(0);
  if (!reader.done()) throw new ChainError('trailing bytes after CBOR');
  return result;
}

/**
 * The leading entries of a CBOR map, read from the start of it, up to the last of `wanted`.
 * Undefined if the input ends before they have all been read.
 */
export function decodeCborMapHead(prefix: Uint8Array, wanted: readonly string[]): Record<string, unknown> | undefined {
  try {
    const head = decoder(prefix).mapHead(wanted);
    return wanted.every((key) => key in head) ? head : undefined;
  } catch (error) {
    if (error instanceof Truncated) return undefined;
    throw error;
  }
}
