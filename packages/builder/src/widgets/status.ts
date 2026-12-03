/** What a Platform node says about itself and the chain, as far as the page shows it. */
export interface PlatformStatus {
  /** Height of the latest Platform block. */
  block: number;
  /** Height of the latest Core block Platform has seen chain-locked. */
  core: number;
  epoch: number;
  /** When the latest Platform block was made, in milliseconds since 1970. */
  blockTime: number;
  /** The node's own clock when it answered, in milliseconds since 1970. */
  nodeTime: number;
}

export const STATUS_PATH = '/org.dash.platform.dapi.v0.Platform/getStatus';
/** A gRPC-web frame holding `GetStatusRequest { v0: {} }`. */
export const STATUS_REQUEST = new Uint8Array([0, 0, 0, 0, 2, 10, 0]);

type Fields = Map<number, Array<number | Uint8Array>>;

/** The fields of a protobuf message: varints as numbers, length-delimited fields as bytes. */
function fields(bytes: Uint8Array): Fields {
  const out: Fields = new Map();
  let offset = 0;
  const varint = (): number => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (offset >= bytes.length) throw new Error('truncated');
      const byte = bytes[offset++] as number;
      value += (byte & 127) * scale;
      if (!(byte & 128)) return value;
      scale *= 128;
    }
  };
  while (offset < bytes.length) {
    const key = varint();
    const type = key % 8;
    const number = Math.floor(key / 8);
    let value: number | Uint8Array;
    if (type === 0) value = varint();
    else if (type === 2) {
      const length = varint();
      if (offset + length > bytes.length) throw new Error('truncated');
      value = bytes.subarray(offset, offset + length);
      offset += length;
    } else if (type === 1 || type === 5) {
      offset += type === 1 ? 8 : 4;
      continue;
    } else throw new Error('unsupported');
    const list = out.get(number);
    if (list) list.push(value);
    else out.set(number, [value]);
  }
  return out;
}

const message = (from: Fields, number: number): Fields => {
  const value = from.get(number)?.[0];
  return value instanceof Uint8Array ? fields(value) : new Map();
};
const numberAt = (from: Fields, at: number): number => {
  const value = from.get(at)?.[0];
  return typeof value === 'number' ? value : 0;
};

/** Reads a gRPC-web answer to `getStatus`. Throws when it holds no status. */
export function parseStatus(body: Uint8Array): PlatformStatus {
  if (body.length < 5 || body[0] !== 0) throw new Error('no status in the answer');
  const length = new DataView(body.buffer, body.byteOffset + 1, 4).getUint32(0);
  if (5 + length > body.length) throw new Error('truncated');
  const v0 = message(fields(body.subarray(5, 5 + length)), 1);
  const chain = message(v0, 3);
  const time = message(v0, 6);
  const block = numberAt(chain, 4);
  if (block <= 0) throw new Error('no status in the answer');
  // A node gives its own clock in seconds and the block's in milliseconds.
  const local = numberAt(time, 1);
  return { block, core: numberAt(chain, 10), epoch: numberAt(time, 4), blockTime: numberAt(time, 2), nodeTime: local < 1e11 ? local * 1000 : local };
}

export interface StatusOptions {
  fetch?: typeof fetch;
  /** How many nodes are asked at once. */
  ask?: number;
  timeoutMs?: number;
  random?: () => number;
}

/**
 * Asks a few of `nodes` for their status and returns the one furthest along, so that one node
 * that has fallen behind does not set what the page shows. Rejects when none answers.
 */
export async function readStatus(nodes: readonly string[], options: StatusOptions = {}): Promise<PlatformStatus> {
  const ask = options.fetch ?? fetch;
  const random = options.random ?? Math.random;
  const pool = [...nodes];
  const picked: string[] = [];
  while (picked.length < (options.ask ?? 3) && pool.length > 0) picked.push(...pool.splice(Math.floor(random() * pool.length), 1));
  const answers = await Promise.all(
    picked.map(async (node) => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 6000);
      try {
        const response = await ask(node + STATUS_PATH, {
          method: 'POST',
          headers: { Accept: 'application/grpc-web+proto', 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
          body: STATUS_REQUEST,
          signal: abort.signal,
        });
        if (!response.ok) return undefined;
        return parseStatus(new Uint8Array(await response.arrayBuffer()));
      } catch {
        return undefined;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const best = answers.filter((answer): answer is PlatformStatus => answer !== undefined).sort((a, b) => b.block - a.block)[0];
  if (!best) throw new Error('no node answered');
  return best;
}

/** How long ago `then` was, in the largest unit that fits: `8 s ago`, `3 min ago`. */
export function ago(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 90) return `${seconds} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

const number = new Intl.NumberFormat('en-US');

/** Writes a status into the slots of a live block: the elements marked `data-k`. */
export function fill(element: Element, status: PlatformStatus): void {
  const values: Record<string, string> = {
    block: number.format(status.block),
    core: status.core ? number.format(status.core) : '–',
    epoch: number.format(status.epoch),
    age: status.blockTime ? ago(status.blockTime, status.nodeTime || Date.now()) : '–',
  };
  for (const slot of element.querySelectorAll('[data-k]')) {
    const value = values[slot.getAttribute('data-k') ?? ''];
    if (value !== undefined && slot.textContent !== value) slot.textContent = value;
  }
}
