import { decodeCbor, decodeCborMapHead } from './cbor.js';
import { LIST_HEAD_KEYS, asDiff, asHead, type ListHead, type MnListDiff } from './mnlist.js';
import { ChainError } from './wire.js';

const CORE = '/org.dash.platform.dapi.v0.Core/';
const MAX_MESSAGE = 16 << 20;
/** How much of a message is looked into before it has arrived whole. */
const PEEK_LIMIT = 64 << 10;

function varint(value: number): number[] {
  const out: number[] = [];
  while (value > 127) {
    out.push((value & 127) | 128);
    value = Math.floor(value / 128);
  }
  out.push(value);
  return out;
}

const frame = (message: number[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(5 + message.length);
  new DataView(out.buffer).setUint32(1, message.length);
  out.set(message, 5);
  return out;
};

interface Field {
  number: number;
  value: number | Uint8Array;
}

/** The top-level fields of a protobuf message: varints and length-delimited fields only. */
export function fields(bytes: Uint8Array): Field[] {
  const out: Field[] = [];
  let offset = 0;
  const read = (): number => {
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      if (offset >= bytes.length) throw new ChainError('truncated protobuf');
      const byte = bytes[offset++] as number;
      value += (byte & 127) * scale;
      if (!(byte & 128)) return value;
      scale *= 128;
    }
    throw new ChainError('protobuf varint too long');
  };
  while (offset < bytes.length) {
    const key = read();
    const type = key % 8;
    const number = Math.floor(key / 8);
    if (type === 0) out.push({ number, value: read() });
    else if (type === 2) {
      const length = read();
      if (offset + length > bytes.length) throw new ChainError('truncated protobuf field');
      out.push({ number, value: bytes.subarray(offset, offset + length) });
      offset += length;
    } else throw new ChainError(`unsupported protobuf wire type ${type}`);
  }
  return out;
}

function grpcError(headers: Headers | Map<string, string>, where: string): ChainError | undefined {
  const status = headers.get('grpc-status');
  if (status === null || status === undefined || status === '0') return undefined;
  const message = decodeURIComponent(headers.get('grpc-message') ?? '');
  return new ChainError(`${where}: gRPC status ${status}${message ? ` (${message})` : ''}`);
}

/**
 * Messages of a gRPC-web response, in order, as they arrive. Throws on a gRPC error status.
 * `peek` sees the start (up to `PEEK_LIMIT` bytes) of a message still arriving; if it returns true, the response is cancelled.
 */
async function* messages(response: Response, where: string, peek?: (partial: Uint8Array) => boolean): AsyncGenerator<Uint8Array> {
  if (!response.ok) throw new ChainError(`${where}: HTTP ${response.status}`);
  const early = grpcError(response.headers, where);
  if (early) throw early;
  if (!response.body) return;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let buffered = 0;
  let peekedLimit = false;
  const copy = (offset: number, length: number): Uint8Array => {
    const out = new Uint8Array(length);
    let skip = offset;
    let written = 0;
    for (const chunk of chunks) {
      if (skip >= chunk.length) {
        skip -= chunk.length;
        continue;
      }
      const take = Math.min(chunk.length - skip, length - written);
      out.set(chunk.subarray(skip, skip + take), written);
      written += take;
      skip = 0;
      if (written === length) break;
    }
    return out;
  };
  const consume = (length: number): Uint8Array => {
    buffered -= length;
    const first = chunks[0];
    if (first && first.length >= length) {
      if (first.length === length) chunks.shift();
      else chunks[0] = first.subarray(length);
      return first.subarray(0, length);
    }
    const out = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      const head = chunks[0] as Uint8Array;
      const take = Math.min(head.length, length - written);
      out.set(head.subarray(0, take), written);
      written += take;
      if (take === head.length) chunks.shift();
      else chunks[0] = head.subarray(take);
    }
    return out;
  };
  try {
    for (;;) {
      while (buffered >= 5) {
        const first = chunks[0] as Uint8Array;
        const header = first.length >= 5 ? first : copy(0, 5);
        const flag = header[0] as number;
        const length = new DataView(header.buffer, header.byteOffset).getUint32(1);
        if (length > MAX_MESSAGE) throw new ChainError(`${where}: message too large`);
        if (buffered < 5 + length) {
          if (peek && !(flag & 0x80) && !peekedLimit) {
            const avail = Math.min(buffered - 5, PEEK_LIMIT);
            if (avail >= PEEK_LIMIT) peekedLimit = true;
            if (avail > 0 && peek(copy(5, avail))) return;
          }
          break;
        }
        peekedLimit = false;
        consume(5);
        const body = consume(length);
        if (flag & 0x80) {
          const trailers = new Map<string, string>();
          for (const line of new TextDecoder().decode(body).split('\r\n')) {
            const colon = line.indexOf(':');
            if (colon > 0) trailers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
          }
          const error = grpcError(trailers, where);
          if (error) throw error;
          return;
        }
        yield body;
      }
      const { value, done } = await reader.read();
      if (done) {
        if (buffered > 0) throw new ChainError(`${where}: truncated response`);
        return;
      }
      if (value.length > 0) {
        chunks.push(value);
        buffered += value.length;
      }
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

export interface DapiOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function call(node: string, method: string, message: number[], options: DapiOptions): Promise<Response> {
  const signals = [AbortSignal.timeout(options.timeoutMs ?? 20000), ...(options.signal ? [options.signal] : [])];
  return (options.fetch ?? fetch)(`${node}${CORE}${method}`, {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
    body: frame(message),
    signal: AbortSignal.any(signals),
  });
}

export async function bestBlockHeight(node: string, options: DapiOptions = {}): Promise<number> {
  for await (const message of messages(await call(node, 'getBestBlockHeight', [], options), `${node} getBestBlockHeight`)) {
    const height = fields(message).find((f) => f.number === 1)?.value;
    if (typeof height === 'number') return height;
  }
  throw new ChainError(`${node} getBestBlockHeight: no height`);
}

/** `count` raw headers from `fromHeight` on, in order. A node that sends fewer or more fails. */
export async function blockHeaders(node: string, fromHeight: number, count: number, options: DapiOptions = {}): Promise<Uint8Array[]> {
  const where = `${node} headers ${fromHeight}+${count}`;
  const out: Uint8Array[] = [];
  const response = await call(node, 'subscribeToBlockHeadersWithChainLocks', [0x10, ...varint(fromHeight), 0x18, ...varint(count)], options);
  for await (const message of messages(response, where)) {
    for (const field of fields(message)) {
      if (field.number !== 1 || !(field.value instanceof Uint8Array)) continue;
      for (const header of fields(field.value)) if (header.number === 1 && header.value instanceof Uint8Array) out.push(header.value);
      if (out.length > count) throw new ChainError(`${where}: too many headers`);
    }
    if (out.length === count) return out;
  }
  if (out.length !== count) throw new ChainError(`${where}: got ${out.length} headers`);
  return out;
}

/** The head of a diff from the start of a `MasternodeListResponse`, once it has arrived. */
function listHead(partial: Uint8Array): ListHead | undefined {
  if (partial[0] !== 0x0a) return undefined;
  let offset = 1;
  while (offset < partial.length && (partial[offset] as number) & 128) offset++;
  if (++offset > partial.length) return undefined;
  const head = decodeCborMapHead(partial.subarray(offset), LIST_HEAD_KEYS);
  return head && asHead(head);
}

export interface ListOptions extends DapiOptions {
  /** Called with the list's head if it arrives before the rest: false stops the download, and only the head is returned. */
  wantList?: (head: ListHead) => boolean;
}

/** The masternode list and quorums at the node's tip, as a diff from genesis, or only its head (see {@link ListOptions}). */
export async function masternodeListDiff(node: string, options: ListOptions = {}): Promise<MnListDiff | ListHead> {
  const where = `${node} masternode list`;
  const { wantList } = options;
  let head: ListHead | undefined;
  let peeking = wantList !== undefined;
  let stopped = false;
  const peek = (partial: Uint8Array): boolean => {
    if (!peeking || !wantList) return false;
    head = listHead(partial);
    // A list whose head is not in its first bytes is read whole.
    if (head || partial.length >= PEEK_LIMIT) peeking = false;
    stopped = head !== undefined && !wantList(head);
    return stopped;
  };
  for await (const message of messages(await call(node, 'subscribeToMasternodeList', [], options), where, peek)) {
    const diff = fields(message).find((f) => f.number === 1)?.value;
    if (diff instanceof Uint8Array) return asDiff(decodeCbor(diff));
  }
  if (stopped && head) return head;
  throw new ChainError(`${where}: no list`);
}
