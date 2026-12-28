import { renderPreview } from './page/render.js';
import type { Template } from './page/templates.js';
import type { Network } from '@dash-sites/core';

export interface TemplatesOptions {
  templates: Template[];
  siteName(): string;
  network: Network;
  /** Called with the template the visitor chose to start from. */
  use(template: Template): void;
}

/** The width a template is drawn at before it is scaled down to a card. */
const SHOT_WIDTH = 720;
const WIDTHS = { desktop: ['Computer', 'none'], phone: ['Phone', '390px'] } as const;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function frame(html: string, title: string): HTMLIFrameElement {
  const node = el('iframe');
  node.setAttribute('sandbox', '');
  node.title = title;
  node.srcdoc = html;
  return node;
}

/**
 * Draws the template gallery into `container`: a card for each template, with the template itself
 * as its picture. A card opens the template full size, with its pages working, before it is chosen.
 */
export function mountTemplates(container: HTMLElement, options: TemplatesOptions): void {
  const html = new Map<string, string>();
  const preview = (template: Template): string => {
    let made = html.get(template.id);
    if (made === undefined) {
      made = renderPreview(template.build(options.network), options.siteName(), () => undefined, '/', options.network);
      html.set(template.id, made);
    }
    return made;
  };

  const dialog = el('dialog', 'tpl-view');
  dialog.setAttribute('aria-label', 'Templates');
  const title = el('b', 'tpl-view-name');
  const about = el('span', 'tpl-view-about');
  const widths = el('div', 'seg');
  widths.setAttribute('role', 'group');
  widths.setAttribute('aria-label', 'Screen size');
  const use = el('button', undefined, 'Use this template');
  use.type = 'button';
  const close = el('button', 'quiet', 'Close');
  close.type = 'button';
  const list = el('div', 'tpl-view-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', 'Templates');
  const stage = el('div', 'tpl-view-stage');
  const names = el('div', 'tpl-view-names');
  names.append(title, about);
  const head = el('div', 'tpl-view-head');
  head.append(names, widths, use, close);
  dialog.append(head, list, stage);

  let shown: Template | undefined;
  let width: keyof typeof WIDTHS = 'desktop';
  const show = (template: Template): void => {
    shown = template;
    title.textContent = template.name;
    about.textContent = template.about;
    const page = frame(preview(template), `The ${template.name} template`);
    page.style.maxWidth = WIDTHS[width][1];
    stage.replaceChildren(page);
    for (const other of list.children) other.setAttribute('aria-pressed', String((other as HTMLElement).dataset.id === template.id));
  };
  const browse = (template: Template): void => {
    show(template);
    dialog.showModal();
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  for (const name of Object.keys(WIDTHS) as Array<keyof typeof WIDTHS>) {
    const button = el('button', undefined, WIDTHS[name][0]);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(name === width));
    button.addEventListener('click', () => {
      width = name;
      for (const other of widths.children) other.setAttribute('aria-pressed', String(other === button));
      const page = stage.querySelector('iframe');
      if (page) page.style.maxWidth = WIDTHS[name][1];
    });
    widths.append(button);
  }
  use.addEventListener('click', () => {
    const chosen = shown;
    dialog.close();
    if (chosen) options.use(chosen);
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => stage.replaceChildren());

  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) (entry.target as HTMLElement).style.setProperty('--shot', String(entry.contentRect.width / SHOT_WIDTH));
  });

  const cards = options.templates.map((template) => {
    const tab = el('button', undefined, template.name);
    tab.type = 'button';
    tab.dataset.id = template.id;
    tab.addEventListener('click', () => show(template));
    list.append(tab);

    const card = el('article', 'tpl');
    card.dataset.template = template.id;
    const cover = el('div', 'tpl-cover');
    const shot = el('div', 'tpl-shot');
    const picture = frame(preview(template), '');
    picture.tabIndex = -1;
    picture.setAttribute('aria-hidden', 'true');
    shot.append(picture);
    cover.append(shot);
    resize.observe(shot);
    const open = el('button', 'tpl-open', template.name);
    open.type = 'button';
    open.setAttribute('aria-label', `${template.name} template: ${template.about}`);
    open.addEventListener('click', () => browse(template));
    const meta = el('div', 'tpl-meta');
    meta.append(open, el('p', 'tpl-marks', template.marks.join(' · ')));
    card.append(cover, meta);
    return card;
  });
  container.replaceChildren(...cards);
  document.body.append(dialog);
  document.getElementById('compare')!.addEventListener('click', () => browse(shown ?? options.templates[0]!));

  const categories = document.getElementById('categories')!;
  const category = document.getElementById('category') as HTMLSelectElement;
  const search = document.getElementById('search') as HTMLInputElement;
  const all = 'All templates';
  const filter = (): void => {
    const query = search.value.trim().toLowerCase();
    for (const button of categories.children) button.setAttribute('aria-pressed', String(button.textContent === category.value));
    cards.forEach((card, index) => {
      const template = options.templates[index]!;
      const words = [template.name, template.category, template.about, ...template.marks].join(' ').toLowerCase();
      card.hidden = (category.value !== all && template.category !== category.value) || !words.includes(query);
    });
    document.getElementById('no-matches')!.hidden = cards.some((card) => !card.hidden);
  };
  for (const name of [all, ...new Set(options.templates.map((template) => template.category))]) {
    category.add(new Option(name));
    const button = el('button', undefined, name);
    button.type = 'button';
    button.addEventListener('click', () => {
      category.value = name;
      filter();
    });
    categories.append(button);
  }
  search.addEventListener('input', filter);
  category.addEventListener('change', filter);
  document.getElementById('reset-search')!.addEventListener('click', () => {
    search.value = '';
    category.value = all;
    filter();
    search.focus();
  });
  filter();
}
