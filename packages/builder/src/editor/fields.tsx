import type { Fields } from '@puckeditor/core';
import type { ReactElement } from 'react';
import { newBlock, type Block, type BlockType } from '../page/model.js';
import { AddressField, ImageField } from './image-field.js';
import { DayField, PollNote } from './poll-field.js';

type Options = ReadonlyArray<readonly [value: string, label: string]>;

const text = (label: string, inline = true) => ({ type: 'text', label, contentEditable: inline }) as const;
const area = (label: string, inline = true) => ({ type: 'textarea', label, contentEditable: inline }) as const;
const choices = (options: Options) => options.map(([value, label]) => ({ value, label }));
const pick = (label: string, options: Options) => ({ type: 'select', label, options: choices(options) }) as const;
const toggle = (label: string, options: Options) => ({ type: 'radio', label, options: choices(options) }) as const;
const link = (label = 'Link') => text(label, false);
const custom = (label: string, render: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => ReactElement) => ({ type: 'custom', label, render }) as const;
export const image = (label: string, kind: 'picture' | 'image' = 'image') => custom(label, ({ value, onChange }) => <ImageField value={value ?? ''} onChange={onChange} kind={kind} label={label} />);
const address = (label: string, hint: string, placeholder: string) => custom(label, ({ value, onChange }) => <AddressField value={value ?? ''} onChange={onChange} label={label} hint={hint} placeholder={placeholder} />);

const ALIGN = toggle('Align', [
  ['left', 'Left'],
  ['center', 'Centre'],
]);

export const FIELDS: { [T in BlockType]: Fields } = {
  header: { name: text('Name'), tagline: area('Tagline'), image: image('Picture', 'picture'), align: ALIGN },
  hero: {
    eyebrow: text('Small line above'),
    title: area('Headline'),
    text: area('Text'),
    cta: text('Button'),
    ctaUrl: link('Button link'),
    more: text('Second button'),
    moreUrl: link('Second button link'),
    image: image('Picture below'),
    look: pick('Background', [
      ['plain', 'None'],
      ['tint', 'Soft panel'],
      ['accent', 'Accent colour'],
    ]),
    align: toggle('Align', [
      ['center', 'Centre'],
      ['left', 'Left'],
    ]),
  },
  heading: { text: text('Heading'), sub: area('Line under it'), align: ALIGN, anchor: text('Name for links to this spot (optional)', false) },
  text: {
    body: {
      type: 'richtext',
      label: 'Text',
      contentEditable: true,
      options: { heading: { levels: [2, 3] }, textAlign: false, codeBlock: false, horizontalRule: false },
    },
  },
  links: {
    style: pick('Shown as', [
      ['list', 'A list'],
      ['buttons', 'Buttons'],
      ['inline', 'A row'],
    ]),
    items: {
      type: 'array',
      label: 'Links',
      max: 40,
      arrayFields: { label: text('Label', false), url: link('Address') },
      defaultItemProps: { label: 'A link', url: 'https://' },
      getItemSummary: (item: { label?: string }) => item.label || 'Link',
    },
  },
  image: {
    src: image('Image'),
    caption: text('Caption'),
    alt: text('Description for screen readers', false),
    size: pick('Size', [
      ['normal', 'As wide as the text'],
      ['wide', 'Wide'],
      ['small', 'Small'],
    ]),
  },
  gallery: {
    columns: toggle('Columns', [
      ['2', '2'],
      ['3', '3'],
      ['4', '4'],
    ]),
    items: {
      type: 'array',
      label: 'Pictures',
      max: 24,
      arrayFields: { src: image('Picture'), caption: text('Caption', false), alt: text('Description for screen readers', false) },
      defaultItemProps: { src: '', caption: '', alt: '' },
      getItemSummary: (item: { caption?: string }, index?: number) => item.caption || `Picture ${(index ?? 0) + 1}`,
    },
  },
  split: {
    image: image('Picture'),
    side: toggle('Picture on the', [
      ['right', 'Right'],
      ['left', 'Left'],
    ]),
    title: text('Heading'),
    body: { type: 'richtext', label: 'Text', contentEditable: true, options: { heading: false, textAlign: false, codeBlock: false, horizontalRule: false } },
    cta: text('Button'),
    ctaUrl: link('Button link'),
  },
  cards: {
    style: toggle('Style', [
      ['plain', 'Plain'],
      ['boxed', 'Boxed'],
    ]),
    items: {
      type: 'array',
      label: 'Cards',
      max: 12,
      arrayFields: { title: text('Title', false), text: area('Text', false), url: link('Link (optional)'), image: image('Picture (optional)') },
      defaultItemProps: { title: 'A card', text: 'A sentence or two about it.', url: '', image: '' },
      getItemSummary: (item: { title?: string }) => item.title || 'Card',
    },
  },
  stats: {
    items: {
      type: 'array',
      label: 'Numbers',
      max: 8,
      arrayFields: { value: text('Number', false), label: text('What it counts', false) },
      defaultItemProps: { value: '42', label: 'of something' },
      getItemSummary: (item: { value?: string; label?: string }) => [item.value, item.label].filter(Boolean).join(' ') || 'Number',
    },
  },
  quote: { text: area('Quote'), name: text('Who said it'), role: text('Who they are') },
  faq: {
    items: {
      type: 'array',
      label: 'Questions',
      max: 30,
      arrayFields: { q: text('Question', false), a: area('Answer', false) },
      defaultItemProps: { q: 'A question people ask', a: 'The answer.' },
      getItemSummary: (item: { q?: string }) => item.q || 'Question',
    },
  },
  prices: {
    title: text('Heading'),
    items: {
      type: 'array',
      label: 'Items',
      max: 40,
      arrayFields: { name: text('Name', false), text: text('Details', false), price: text('Price', false) },
      defaultItemProps: { name: 'An item', text: '', price: '1 DASH' },
      getItemSummary: (item: { name?: string; price?: string }) => [item.name, item.price].filter(Boolean).join(', ') || 'Item',
    },
  },
  timeline: {
    items: {
      type: 'array',
      label: 'Entries',
      max: 40,
      arrayFields: { when: text('When', false), title: text('Title', false), text: area('Details', false) },
      defaultItemProps: { when: '10:00', title: 'Something happens', text: '' },
      getItemSummary: (item: { when?: string; title?: string }) => [item.when, item.title].filter(Boolean).join(' ') || 'Entry',
    },
  },
  button: {
    label: text('Label'),
    url: link('Address'),
    style: toggle('Style', [
      ['solid', 'Filled'],
      ['outline', 'Outline'],
    ]),
    align: ALIGN,
  },
  video: {
    url: address('Video address', 'A link to a video or audio file, an ipfs:// address, or a YouTube, Vimeo or Odysee page.', 'https://… or ipfs://…'),
    poster: image('Picture shown before it plays (optional)'),
    caption: text('Caption'),
  },
  embed: {
    url: address('Address or embed code', 'Paste the address of a page, or the embed code a service gives you: a form, a map, a playlist.', 'https://… or <iframe …>'),
    height: pick('Height', [
      ['short', 'Short'],
      ['medium', 'Medium'],
      ['tall', 'Tall'],
      ['page', 'A whole screen'],
    ]),
    title: text('What it is, for screen readers', false),
  },
  posts: {
    title: text('Heading'),
    show: toggle('Show', [
      ['all', 'Every post, in pages'],
      ['latest', 'Only the latest'],
    ]),
    count: pick('Posts at a time', [
      ['3', '3'],
      ['6', '6'],
      ['9', '9'],
      ['12', '12'],
      ['24', '24'],
    ]),
    style: toggle('Style', [
      ['list', 'List'],
      ['cards', 'Cards'],
    ]),
  },
  menu: {
    style: toggle('Shown as', [
      ['row', 'A row'],
      ['list', 'A list'],
    ]),
  },
  pager: {},
  callout: {
    tone: pick('Kind', [
      ['note', 'Note'],
      ['tip', 'Tip'],
      ['warning', 'Warning'],
    ]),
    title: text('Title'),
    text: area('Text'),
  },
  code: { code: area('Code', false), caption: text('Caption') },
  pay: {
    to: text('Your Dash address', false),
    amount: text('Amount in DASH (optional)', false),
    label: text('What it is for', false),
    note: area('A line under it', false),
    look: toggle('Shown as', [
      ['card', 'QR code and button'],
      ['button', 'Button only'],
    ]),
  },
  chain: {
    title: text('Heading'),
    look: toggle('Shown as', [
      ['cards', 'Big numbers'],
      ['line', 'One line'],
    ]),
  },
  comments: {
    title: text('Heading', false),
    order: toggle('Order', [
      ['newest', 'Newest first'],
      ['oldest', 'Oldest first'],
    ]),
    count: pick('Comments at a time', [
      ['5', '5'],
      ['10', '10'],
      ['20', '20'],
      ['50', '50'],
    ]),
    thread: text('Thread name (advanced): pages that share one share their comments. Empty means this page has its own.', false),
  },
  poll: {
    note: custom('About polls', () => <PollNote />),
    question: text('Question', false),
    options: {
      type: 'array',
      label: 'Options, 2 to 8',
      max: 8,
      min: 2,
      arrayFields: { label: text('Option', false) },
      defaultItemProps: { label: 'Another option' },
      getItemSummary: (item: { label?: string }) => item.label || 'Option',
    },
    closes: custom('Last day to vote (optional)', ({ value, onChange }) => <DayField value={value ?? ''} onChange={onChange} />),
  },
  signin: { label: text('Button text', false) },
  divider: {},
  spacer: {
    size: toggle('Size', [
      ['small', 'Small'],
      ['medium', 'Medium'],
      ['large', 'Large'],
    ]),
  },
  footer: { text: text('Text') },
};

/** What a block holds when it is first dropped on a page. */
export const DEFAULTS: { [T in BlockType]: Block<T>['props'] } = {
  header: newBlock('header', { name: 'Your name', tagline: 'One line about you or your project.' }).props,
  hero: newBlock('hero', { eyebrow: 'New', title: 'Say the one thing that matters', text: 'A sentence or two that makes someone want to read on.', cta: 'Get started', ctaUrl: '#more', more: 'Learn more', moreUrl: '#more' }).props,
  heading: newBlock('heading', { text: 'A new section', sub: '' }).props,
  text: newBlock('text', { body: '<p>Say what this page is about. Select text to make it bold, add a link or a heading.</p>' }).props,
  links: newBlock('links', { items: [{ label: 'Write to me', url: 'mailto:you@example.com' }] }).props,
  image: newBlock('image').props,
  gallery: newBlock('gallery', { items: [1, 2, 3].map(() => ({ src: '', alt: '', caption: '' })) }).props,
  split: newBlock('split', { title: 'A picture and its story', body: '<p>Put a picture on one side and tell people about it on the other.</p>' }).props,
  cards: newBlock('cards', { items: [1, 2, 3].map((n) => ({ image: '', title: `Card ${n}`, text: 'A sentence or two about it.', url: '' })) }).props,
  stats: newBlock('stats', { items: [{ value: '12', label: 'years at it' }, { value: '340', label: 'things made' }, { value: '1', label: 'kitchen table' }] }).props,
  quote: newBlock('quote', { text: 'Something kind that someone said about your work.', name: 'A happy customer', role: '' }).props,
  faq: newBlock('faq', { items: [{ q: 'A question people ask', a: 'The answer.' }, { q: 'Another one', a: 'And its answer.' }] }).props,
  prices: newBlock('prices', { title: 'Prices', items: [{ name: 'An item', text: 'What you get', price: '0.5 DASH' }, { name: 'Another', text: '', price: '1 DASH' }] }).props,
  timeline: newBlock('timeline', { items: [{ when: '2024', title: 'Something began', text: '' }, { when: '2026', title: 'Something else', text: '' }] }).props,
  button: newBlock('button', { label: 'Get in touch', url: 'mailto:you@example.com' }).props,
  video: newBlock('video').props,
  embed: newBlock('embed').props,
  posts: newBlock('posts', { title: 'Latest posts' }).props,
  menu: newBlock('menu').props,
  pager: {},
  callout: newBlock('callout', { title: 'Good to know', text: 'Something worth pointing out.' }).props,
  code: newBlock('code', { code: 'npx dash-sites publish ./site --name alice' }).props,
  pay: newBlock('pay', { label: 'Support my work' }).props,
  chain: newBlock('chain', { title: 'Dash Platform, right now' }).props,
  comments: newBlock('comments', { title: 'Comments' }).props,
  poll: newBlock('poll', { question: 'What should we do next?', options: [{ label: 'More of the same' }, { label: 'Something new' }, { label: 'Take a break' }] }).props,
  signin: newBlock('signin', { label: 'Sign in with Dash' }).props,
  divider: {},
  spacer: newBlock('spacer').props,
  footer: newBlock('footer', { text: 'Published on Dash Platform.' }).props,
};
