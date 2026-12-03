export type Theme = 'auto' | 'dash' | 'paper' | 'ink' | 'night' | 'forest' | 'signal' | 'terminal' | 'blossom';
export type Font = 'theme' | 'sans' | 'serif' | 'mono' | 'round' | 'mix';

const SANS = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
const SERIF = 'Georgia,"Iowan Old Style","Times New Roman",serif';
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const ROUND = 'ui-rounded,"SF Pro Rounded","Hiragino Maru Gothic ProN",Quicksand,Nunito,system-ui,sans-serif';
const GROTESK = '"Helvetica Neue",Helvetica,Arial,sans-serif';

interface Look {
  label: string;
  /** What the look is for, in a few words. */
  hint: string;
  /** Follows each visitor's light or dark setting. */
  both: boolean;
  /** Background, text, soft text, lines, accent, text on the accent, and the surface of cards. A pair is light then dark. */
  colors: Record<'bg' | 'fg' | 'muted' | 'line' | 'accent' | 'on' | 'card', string | [string, string]>;
  font: string;
  head: string;
  /** Weight and letter spacing of headings, and how round corners are. */
  weight: number;
  tracking: string;
  radius: string;
  /** Rules beyond the variables, each a flat rule. */
  extra?: string;
}

const LOOKS: Record<Theme, Look> = {
  auto: {
    label: 'Auto',
    hint: 'Light or dark, as each visitor has it',
    both: true,
    colors: { bg: ['#f6f7f9', '#0d1420'], fg: ['#141a22', '#e9eef6'], muted: ['#5b6577', '#93a1b5'], line: ['#dde2ea', '#243247'], accent: ['#0b5cad', '#6cc2ff'], on: ['#ffffff', '#04121f'], card: ['#ffffff', '#131d2c'] },
    font: SANS,
    head: SANS,
    weight: 700,
    tracking: '-.03em',
    radius: '8px',
  },
  dash: {
    label: 'Dash',
    hint: 'Dash blue, light or dark',
    both: true,
    colors: { bg: ['#ffffff', '#070d17'], fg: ['#0b1a2b', '#eaf2fb'], muted: ['#55657a', '#8fa3ba'], line: ['#dbe4ee', '#1c2b40'], accent: ['#0072c6', '#3ab0ff'], on: ['#ffffff', '#031019'], card: ['#f3f8fd', '#0e1a2a'] },
    font: SANS,
    head: SANS,
    weight: 750,
    tracking: '-.035em',
    radius: '12px',
  },
  paper: {
    label: 'Paper',
    hint: 'Warm and bookish',
    both: false,
    colors: { bg: '#f6f4ef', fg: '#1c1b19', muted: '#6b675e', line: '#dcd7cb', accent: '#0b5cad', on: '#ffffff', card: '#fffdf8' },
    font: SERIF,
    head: SERIF,
    weight: 400,
    tracking: '-.02em',
    radius: '4px',
  },
  ink: {
    label: 'Ink',
    hint: 'Black on white, editorial',
    both: true,
    colors: { bg: ['#ffffff', '#0b0b0c'], fg: ['#111111', '#f2f2f2'], muted: ['#666666', '#a0a0a0'], line: ['#e4e4e4', '#2a2a2c'], accent: ['#111111', '#f2f2f2'], on: ['#ffffff', '#0b0b0c'], card: ['#f5f5f5', '#161618'] },
    font: GROTESK,
    head: GROTESK,
    weight: 800,
    tracking: '-.045em',
    radius: '0',
  },
  night: {
    label: 'Night',
    hint: 'Deep navy, always dark',
    both: false,
    colors: { bg: '#0d1420', fg: '#e9eef6', muted: '#93a1b5', line: '#243247', accent: '#6cc2ff', on: '#04121f', card: '#131d2c' },
    font: SANS,
    head: SANS,
    weight: 700,
    tracking: '-.03em',
    radius: '8px',
  },
  forest: {
    label: 'Forest',
    hint: 'Green and gold',
    both: false,
    colors: { bg: '#10261d', fg: '#eef3e6', muted: '#a9bda9', line: '#28483a', accent: '#e8c468', on: '#1a1503', card: '#173326' },
    font: SANS,
    head: SERIF,
    weight: 400,
    tracking: '-.02em',
    radius: '6px',
  },
  signal: {
    label: 'Signal',
    hint: 'Loud yellow, typewriter type',
    both: false,
    colors: { bg: '#ffe45c', fg: '#141414', muted: '#4a4424', line: '#14141433', accent: '#141414', on: '#ffe45c', card: '#fff09a' },
    font: MONO,
    head: MONO,
    weight: 800,
    tracking: '-.04em',
    radius: '0',
    extra: 'h1{text-transform:lowercase}a{text-decoration-thickness:2px}',
  },
  terminal: {
    label: 'Terminal',
    hint: 'Green on black',
    both: false,
    colors: { bg: '#0a0f0a', fg: '#c8f7c5', muted: '#7fae7c', line: '#1f3d1f', accent: '#5dfc8a', on: '#04140a', card: '#0f1a0f' },
    font: MONO,
    head: MONO,
    weight: 700,
    tracking: '-.02em',
    radius: '2px',
  },
  blossom: {
    label: 'Blossom',
    hint: 'Soft pink, rounded',
    both: false,
    colors: { bg: '#fff5f7', fg: '#3b1024', muted: '#8a5a6b', line: '#f6cfdb', accent: '#c72a62', on: '#ffffff', card: '#ffffff' },
    font: ROUND,
    head: ROUND,
    weight: 800,
    tracking: '-.02em',
    radius: '18px',
  },
};

const FONTS: Record<Exclude<Font, 'theme'>, { font: string; head: string }> = {
  sans: { font: SANS, head: SANS },
  serif: { font: SERIF, head: SERIF },
  mono: { font: MONO, head: MONO },
  round: { font: ROUND, head: ROUND },
  mix: { font: SANS, head: SERIF },
};

export const FONT_LABELS: Record<Font, string> = { theme: 'As the look has it', sans: 'Sans', serif: 'Serif', mono: 'Typewriter', round: 'Rounded', mix: 'Serif headings' };

export const isTheme = (value: string): value is Theme => Object.hasOwn(LOOKS, value);

/** sRGB relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const channel = (at: number): number => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Black or white, whichever stands out more on `hex`. One of the two always reaches 4.5:1. */
export function inkOn(hex: string): string {
  const light = luminance(hex);
  return (light + 0.05) / 0.05 > 1.05 / (light + 0.05) ? '#000000' : '#ffffff';
}

/** `hex` brought `share` of the way to `toward`. */
function mixed(hex: string, toward: string, share: number): string {
  const channel = (at: number): string =>
    Math.round(parseInt(hex.slice(at, at + 2), 16) * (1 - share) + parseInt(toward.slice(at, at + 2), 16) * share)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

/** `hex` brought 45% of the way to white, for an accent that has to show on a dark background. */
const lightened = (hex: string): string => mixed(hex, '#ffffff', 0.45);

function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** `accent` as text on `bg`: itself where it reads at 4.5:1, or else brought toward `fg` until it does. */
function readable(accent: string, bg: string, fg: string): string {
  for (let step = 0; step < 20; step++) {
    const shade = mixed(accent, fg, step / 20);
    if (contrast(shade, bg) >= 4.5) return shade;
  }
  return fg;
}

export interface StyleOptions {
  /** `#rrggbb`, or empty for the look's own accent. */
  accent?: string;
  font?: Font;
}

/**
 * The rules a look contributes: one `:root` rule with its variables, and its type. Flat rules
 * only, because the page's stylesheet is filtered rule by rule.
 */
export function themeCss(theme: Theme, options: StyleOptions = {}): string {
  const look = LOOKS[theme];
  const colors: Record<string, string | [string, string]> = { ...look.colors };
  if (options.accent) {
    const dark = lightened(options.accent);
    colors.accent = look.both ? [options.accent, dark] : options.accent;
    colors.on = look.both ? [inkOn(options.accent), inkOn(dark)] : inkOn(options.accent);
    const side = (value: string | [string, string], at: 0 | 1): string => (typeof value === 'string' ? value : value[at]);
    const light = readable(options.accent, side(look.colors.bg, 0), side(look.colors.fg, 0));
    const night = readable(dark, side(look.colors.bg, 1), side(look.colors.fg, 1));
    if (light !== options.accent || (look.both && night !== dark)) colors.link = look.both ? [light, night] : light;
  }
  colors.link ??= 'var(--accent)';
  const fonts = options.font && options.font !== 'theme' ? FONTS[options.font] : look;
  const vars = Object.entries(colors)
    .map(([name, value]) => `--${name}:${typeof value === 'string' ? value : `light-dark(${value[0]},${value[1]})`}`)
    .join(';');
  return `:root{${look.both ? 'color-scheme:light dark;' : ''}${vars};--r:${look.radius};--head:${fonts.head}}body{font-family:${fonts.font}}h1,h2,h3{font-family:var(--head);font-weight:${look.weight};letter-spacing:${look.tracking}}${look.extra ?? ''}`;
}

/** The legacy shape: each look's label and rules. */
export const THEMES = Object.fromEntries((Object.keys(LOOKS) as Theme[]).map((theme) => [theme, { label: LOOKS[theme].label, hint: LOOKS[theme].hint, css: themeCss(theme) }])) as Record<Theme, { label: string; hint: string; css: string }>;

/** A look's background, text and accent as plain colours for a swatch: light then dark where the look has both. */
export function swatch(theme: Theme): Array<{ bg: string; fg: string; accent: string }> {
  const { colors, both } = LOOKS[theme];
  const pick = (value: string | [string, string], at: 0 | 1): string => (typeof value === 'string' ? value : value[at]);
  const shades: ReadonlyArray<0 | 1> = both ? [0, 1] : [0];
  return shades.map((at) => ({ bg: pick(colors.bg, at), fg: pick(colors.fg, at), accent: pick(colors.accent, at) }));
}
