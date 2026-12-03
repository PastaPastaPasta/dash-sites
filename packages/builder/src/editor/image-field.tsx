import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { findSiteAsset, onSiteAssetsChange, putSiteAsset, siteAssets } from '../assets.js';
import { dataUrl } from '../files.js';
import { feesVersion, onFeesChange, platformPrice, sizeText } from '../page/cost.js';
import { ACCEPTED_IMAGES, DEFAULT_SIDE, IMAGE_SIDES, makeVariants, PICTURE_SIDES, pickDefault, variantsOf, type ImageVariant } from '../page/images.js';
import { browserUrl, pastedAddress } from '../page/media.js';
import { isSiteImage, mediaUrl } from '../page/model.js';

const urls = new WeakMap<Uint8Array, string>();

/** The address the builder shows an image from: a data address for one the site stores, the image's own for one kept elsewhere. */
export function imageUrl(path: string): string | undefined {
  if (!isSiteImage(path)) return browserUrl(path);
  const asset = findSiteAsset(path);
  if (!asset) return undefined;
  let url = urls.get(asset.bytes);
  if (!url) {
    url = dataUrl(asset.bytes, asset.type);
    urls.set(asset.bytes, url);
  }
  return url;
}

export const useAssets = () => useSyncExternalStore(onSiteAssetsChange, siteAssets);

const describe = (variant: ImageVariant): string => [`${variant.width} × ${variant.height}`, sizeText(variant.bytes.length), platformPrice(variant)].filter(Boolean).join(', ');

export function ImageField({ value, onChange, kind, label }: { value: string; onChange: (path: string) => void; kind: 'picture' | 'image'; label: string }) {
  useAssets();
  useSyncExternalStore(onFeesChange, feesVersion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<ImageVariant[] | undefined>(() => (value ? variantsOf(value) : undefined));
  useEffect(() => setOptions(value ? variantsOf(value) : undefined), [value]);
  const outside = value !== '' && !isSiteImage(value);
  const [typed, setTyped] = useState(outside ? value : '');
  const [byAddress, setByAddress] = useState(outside);
  useEffect(() => {
    if (value !== '' && !isSiteImage(value)) {
      setTyped(value);
      setByAddress(true);
    }
  }, [value]);
  const asset = value && !outside ? findSiteAsset(value) : undefined;
  const current = useMemo(() => options?.find((variant) => variant.path === value), [options, value]);

  const add = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const made = await makeVariants(file, kind === 'picture' ? PICTURE_SIDES : IMAGE_SIDES);
      const chosen = pickDefault(made, DEFAULT_SIDE[kind]);
      putSiteAsset(chosen);
      setOptions(made);
      onChange(chosen.path);
    } catch (caught) {
      setError(String((caught as Error)?.message ?? caught));
    } finally {
      setBusy(false);
    }
  };

  const shrink = async (): Promise<void> => {
    if (!asset) return;
    setBusy(true);
    try {
      setOptions(await makeVariants(new Blob([asset.bytes as BlobPart], { type: asset.type }), kind === 'picture' ? PICTURE_SIDES : IMAGE_SIDES, asset));
    } catch (caught) {
      setError(String((caught as Error)?.message ?? caught));
    } finally {
      setBusy(false);
    }
  };

  const pick = (path: string): void => {
    const variant = options?.find((option) => option.path === path);
    if (!variant) return;
    putSiteAsset(variant);
    onChange(variant.path);
  };

  return (
    <div className="ed-image">
      <span className="ed-label">{label}</span>
      {asset || outside ? <img className={kind === 'picture' ? 'ed-thumb round' : 'ed-thumb'} src={imageUrl(value)} alt="" /> : null}
      {value && !asset && !outside ? <p className="ed-note">This image was not kept with the draft. Choose it again.</p> : null}
      {asset && current ? (
        <label className="ed-size">
          <span>Size and price</span>
          <select value={value} onChange={(event) => pick(event.target.value)}>
            {options?.map((variant) => (
              <option key={variant.path} value={variant.path}>
                {describe(variant)}
              </option>
            ))}
          </select>
        </label>
      ) : asset ? (
        <p className="ed-note">
          {sizeText(asset.bytes.length)}.{' '}
          <button type="button" className="ed-link" onClick={() => void shrink()} disabled={busy}>
            Show smaller sizes
          </button>
        </p>
      ) : null}
      <div className="ed-row">
        <label className="ed-pick">
          {busy ? 'Resizing…' : asset ? 'Choose another' : 'Choose a picture'}
          <input type="file" accept={ACCEPTED_IMAGES} disabled={busy} onChange={(event) => void add(event.target.files?.[0]).finally(() => (event.target.value = ''))} />
        </label>
        {!byAddress ? (
          <button type="button" className="ed-link" onClick={() => setByAddress(true)} disabled={busy}>
            Use an address
          </button>
        ) : null}
        {value ? (
          <button
            type="button"
            className="ed-link"
            onClick={() => {
              setTyped('');
              setByAddress(false);
              onChange('');
            }}
            disabled={busy}
          >
            Remove
          </button>
        ) : null}
      </div>
      {byAddress ? (
        <label className="ed-size">
          <span>Address of the image</span>
          <input
            type="text"
            inputMode="url"
            spellCheck={false}
            placeholder="https://… or ipfs://…"
            value={typed}
            onChange={(event) => {
              const next = pastedAddress(event.target.value);
              setTyped(event.target.value);
              if (next === '' || mediaUrl(next)) onChange(next);
            }}
            onBlur={() => setTyped((now) => pastedAddress(now))}
          />
        </label>
      ) : null}
      {byAddress && typed !== '' && !mediaUrl(pastedAddress(typed)) ? <p className="ed-error">Use an address that starts with https:// or ipfs://</p> : null}
      {error ? <p className="ed-error">{error}</p> : null}
      <p className="ed-note">
        {outside
          ? 'This image stays at its address. It costs nothing to store, and shows for as long as that address serves it.'
          : 'A picture you choose is resized and stored in your site as WebP. Pictures cost more than anything else on a page, so pick the smallest size that looks right. A picture at an address (https or IPFS) costs nothing.'}
      </p>
    </div>
  );
}

/** A field for the address of a video or of a page to embed. Embed code pasted into it is cut down to its address. */
export function AddressField({ value, onChange, label, hint, placeholder }: { value: string; onChange: (value: string) => void; label: string; hint: string; placeholder: string }) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped((now) => (pastedAddress(now) === value ? now : value)), [value]);
  const wanted = pastedAddress(typed);
  const bad = typed.trim() !== '' && !mediaUrl(wanted);
  return (
    <div className="ed-image">
      <label className="ed-size">
        <span className="ed-label">{label}</span>
        <textarea
          rows={2}
          spellCheck={false}
          placeholder={placeholder}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            const next = pastedAddress(event.target.value);
            if (next === '' || mediaUrl(next)) onChange(next);
          }}
          onBlur={() => setTyped((now) => (mediaUrl(pastedAddress(now)) ? pastedAddress(now) : now))}
        />
      </label>
      {bad ? <p className="ed-error">Use an address that starts with https:// or ipfs://</p> : null}
      <p className="ed-note">{hint}</p>
      {value && mediaUrl(value) ? (
        <p className="ed-note">
          <a className="ed-link" href={browserUrl(value)} target="_blank" rel="noopener noreferrer">
            Open it in a new tab
          </a>{' '}
          to check it.
        </p>
      ) : null}
    </div>
  );
}
