import { createElement, type ReactNode } from 'react';
import { isElement, isRaw, type Attrs, type Child } from '../page/markup.js';

/** Attributes React names differently from HTML. */
const NAMES: Record<string, string> = { class: 'className', playsinline: 'playsInline', allowfullscreen: 'allowFullScreen', referrerpolicy: 'referrerPolicy', datetime: 'dateTime', maxlength: 'maxLength' };
/** Attributes that are on or off: HTML writes them empty, React wants `true`. */
const SWITCHES = new Set(['controls', 'playsinline', 'allowfullscreen']);

/** A `style` attribute as React takes it: custom properties (`--w`) keep their names, others become camelCase. */
export function styleObject(style: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const declaration of style.split(';')) {
    const at = declaration.indexOf(':');
    if (at <= 0) continue;
    const name = declaration.slice(0, at).trim();
    out[name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = declaration.slice(at + 1).trim();
  }
  return out;
}

function reactProps(attrs: Attrs, key: number | undefined): Record<string, unknown> {
  const props: Record<string, unknown> = key === undefined ? {} : { key };
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    props[NAMES[name] ?? name] = SWITCHES.has(name) ? true : name === 'style' ? styleObject(value) : value;
  }
  return props;
}

/**
 * Draws a block's markup with React for the editor canvas. The markup comes from the same view
 * function the published page uses; nodes Puck passes for in-place editing go through unchanged.
 */
export function toReact(child: Child | ReactNode, key?: number): ReactNode {
  if (child === null || child === undefined || child === false) return null;
  if (typeof child === 'string') return child;
  if (Array.isArray(child)) return child.map((item, index) => toReact(item as Child, index));
  if (isElement(child)) {
    const props = reactProps(child.attrs, key);
    const [only] = child.children;
    if (child.children.length === 1 && isRaw(only)) return createElement(child.tag, { ...props, dangerouslySetInnerHTML: { __html: only.html } });
    return createElement(child.tag, props, ...child.children.map((item, index) => toReact(item, index)));
  }
  if (isRaw(child)) return createElement('div', { key, dangerouslySetInnerHTML: { __html: child.html } });
  return child as ReactNode;
}
