import { mediaUrl } from './model.js';

/**
 * The gateway an `ipfs://` address is shown through on a published page. A page without scripts can
 * name only one, so it is one that serves files to any page today: ipfs.io and dweb.link stopped in 2026.
 */
export const IPFS_GATEWAY = 'https://ipfs.filebase.io/ipfs/';

/** The address a browser loads for an `https://` or `ipfs://` reference. */
export function browserUrl(ref: string): string | undefined {
  const url = mediaUrl(ref);
  if (!url) return undefined;
  return url.startsWith('ipfs://') ? `${IPFS_GATEWAY}${url.slice('ipfs://'.length)}` : url;
}

export type Playable =
  | { kind: 'video' | 'audio'; src: string }
  /** A player another site provides, shown in a frame. */
  | { kind: 'frame'; src: string; provider: string };

const AUDIO = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;
const YOUTUBE_ID = /^[\w-]{6,20}$/;

function youtube(url: URL): string | undefined {
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const list = url.searchParams.get('list');
  const listPart = list && /^[\w-]{10,64}$/.test(list) ? list : undefined;
  let id: string | undefined;
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const [, kind, value] = url.pathname.split('/');
    if (kind === 'watch') id = url.searchParams.get('v') ?? undefined;
    else if (kind === 'shorts' || kind === 'embed' || kind === 'live' || kind === 'v') id = value;
    else if (kind === 'playlist' && listPart) return `https://www.youtube-nocookie.com/embed/videoseries?list=${listPart}`;
  } else return undefined;
  if (!id || !YOUTUBE_ID.test(id) || id === 'videoseries') return listPart ? `https://www.youtube-nocookie.com/embed/videoseries?list=${listPart}` : undefined;
  return `https://www.youtube-nocookie.com/embed/${id}${listPart ? `?list=${listPart}` : ''}`;
}

/** Vimeo's player for a video. An unlisted one plays only with the key its address carries. */
const vimeo = (id: string, key: string | null | undefined): string => `https://player.vimeo.com/video/${id}${key && /^[0-9a-f]{6,40}$/i.test(key) ? `?h=${key}` : ''}`;

/** The address of a known provider's player for a page address someone copied from their browser. */
function player(url: URL): { src: string; provider: string } | undefined {
  const host = url.hostname.replace(/^www\./, '');
  const tube = youtube(url);
  if (tube) return { src: tube, provider: 'YouTube' };
  if (host === 'vimeo.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const at = parts.findIndex((part) => /^\d{5,12}$/.test(part));
    if (at >= 0) return { src: vimeo(parts[at] as string, url.searchParams.get('h') ?? parts[at + 1]), provider: 'Vimeo' };
  }
  const played = host === 'player.vimeo.com' ? /^\/video\/(\d+)/.exec(url.pathname) : null;
  if (played) return { src: vimeo(played[1] as string, url.searchParams.get('h')), provider: 'Vimeo' };
  if (host === 'odysee.com') {
    const path = url.pathname.replace(/^\/\$\/embed/, '');
    if (/^\/@?[^/]+(\/[^/]+)?$/.test(path) && path.length > 2) return { src: `https://odysee.com/$/embed${path}`, provider: 'Odysee' };
  }
  if (host === 'open.spotify.com') {
    const match = /^\/(?:embed\/)?(track|episode|show|playlist|album)\/([A-Za-z0-9]{10,40})/.exec(url.pathname);
    if (match) return { src: `https://open.spotify.com/embed/${match[1]}/${match[2]}`, provider: 'Spotify' };
  }
  if (host === 'rumble.com' && url.pathname.startsWith('/embed/')) return { src: `https://rumble.com${url.pathname}`, provider: 'Rumble' };
  return undefined;
}

/** How a video block plays its address: a known provider's player, or the file itself. */
export function playable(ref: string): Playable | undefined {
  const address = browserUrl(ref);
  if (!address) return undefined;
  const url = new URL(address);
  const known = ref.startsWith('ipfs://') ? undefined : player(url);
  if (known) return { kind: 'frame', ...known };
  return { kind: AUDIO.test(url.pathname) ? 'audio' : 'video', src: address };
}

/** What an embed block frames: the provider's player for a known address, otherwise the address itself. */
export function embedTarget(ref: string): { src: string; provider: string } | undefined {
  const address = browserUrl(ref);
  if (!address) return undefined;
  const url = new URL(address);
  return (ref.startsWith('ipfs://') ? undefined : player(url)) ?? { src: address, provider: url.hostname.replace(/^www\./, '') };
}

/**
 * What someone pasted into an address field: an address, or the embed code a service gives
 * (`<iframe src="…">`), from which the address is taken.
 */
export function pastedAddress(input: string): string {
  const trimmed = input.trim();
  const frame = /<iframe\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(trimmed);
  const src = frame ? [...(frame[1] as string).matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].find((attribute) => attribute[1]?.toLowerCase() === 'src') : undefined;
  const address = (frame ? (src?.[2] ?? src?.[3] ?? src?.[4] ?? '') : trimmed).replace(/&amp;/g, '&').trim();
  if (/^\/\//.test(address)) return `https:${address}`;
  if (/^(https?|ipfs):\/\//i.test(address) || address === '') return address.replace(/^http:\/\//i, 'https://');
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})(\/.*)?$/.test(address)) return `ipfs://${address}`;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(address) ? `https://${address}` : address;
}
