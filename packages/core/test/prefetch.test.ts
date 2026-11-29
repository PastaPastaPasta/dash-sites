import { describe, expect, it } from 'vitest';
import { networkConfig, utf8 } from '../src/index.js';
import { encodeCompositeNameQuery, GET_DOCUMENTS_PATH, GET_EPOCHS_INFO_BODY, GET_EPOCHS_INFO_PATH, PlatformPrefetch } from '../src/prefetch.js';

const MAINNET = networkConfig('mainnet');

function grpcOk(payload: Uint8Array): Uint8Array {
  const trailer = utf8.encode('grpc-status:0\r\n');
  const out = new Uint8Array(10 + payload.length + trailer.length);
  const view = new DataView(out.buffer);
  view.setUint32(1, payload.length);
  out.set(payload, 5);
  out[5 + payload.length] = 0x80;
  view.setUint32(6 + payload.length, trailer.length);
  out.set(trailer, 10 + payload.length);
  return out;
}

describe('PlatformPrefetch with its own nodes', () => {
  it('races the nodes it is given and answers the SDK once from them', async () => {
    const epochs = grpcOk(new Uint8Array([1]));
    const documents = grpcOk(new Uint8Array([2]));
    const sent: string[] = [];
    const network = (async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      sent.push(url);
      if (url.endsWith(GET_EPOCHS_INFO_PATH)) return new Response(epochs as BodyInit);
      if (url.endsWith(GET_DOCUMENTS_PATH)) return new Response(documents as BodyInit);
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    let release!: (nodes: string[]) => void;
    const prefetch = new PlatformPrefetch({
      fetch: network,
      candidates: () => new Promise((resolve) => (release = resolve)),
      contractId: MAINNET.contractId,
      normalizedLabel: 'easy4y0u',
      preload: true,
    });
    prefetch.start();
    let live = 0;
    const wrapped = prefetch.wrapFetch((async () => {
      live++;
      return new Response('live');
    }) as typeof fetch);

    // The SDK's read arrives before the nodes are known: it waits for the prefetch rather than missing it.
    const query = encodeCompositeNameQuery(MAINNET.contractId, 'easy4y0u', true);
    const early = wrapped(`https://9.9.9.9:443${GET_DOCUMENTS_PATH}`, { method: 'POST', body: query as BodyInit });
    release(['https://1.1.1.1:443', 'https://2.2.2.2:443']);
    expect(new Uint8Array(await (await early).arrayBuffer())).toEqual(documents);

    expect(await prefetch.takeAddresses(500, 2)).toEqual(expect.arrayContaining(['https://1.1.1.1:443', 'https://2.2.2.2:443']));
    expect(prefetch.raced).toEqual(['https://1.1.1.1:443', 'https://2.2.2.2:443']);
    const epochReply = await wrapped(`https://1.1.1.1:443${GET_EPOCHS_INFO_PATH}`, { method: 'POST', body: GET_EPOCHS_INFO_BODY as BodyInit });
    expect(new Uint8Array(await epochReply.arrayBuffer())).toEqual(epochs);
    expect(live).toBe(0);
    expect(sent.every((url) => url.startsWith('https://1.1.1.1:443/') || url.startsWith('https://2.2.2.2:443/'))).toBe(true);

    expect(await (await wrapped(`https://1.1.1.1:443${GET_DOCUMENTS_PATH}`, { method: 'POST', body: query as BodyInit })).text()).toBe('live');
  });

  it('passes the SDK through when there are no nodes to race', async () => {
    const prefetch = new PlatformPrefetch({ fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, contractId: MAINNET.contractId, normalizedLabel: 'a' });
    prefetch.start();
    expect(await prefetch.takeAddresses(50, 1)).toBeUndefined();
    const wrapped = prefetch.wrapFetch((async () => new Response('live')) as typeof fetch);
    const query = encodeCompositeNameQuery(MAINNET.contractId, 'a', true);
    expect(await (await wrapped(`https://1.1.1.1:443${GET_DOCUMENTS_PATH}`, { method: 'POST', body: query as BodyInit })).text()).toBe('live');
  });
});
