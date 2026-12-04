import type { BlockType } from '../page/model.js';

const PATHS: Record<BlockType, string> = {
  header: 'M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3 2.7-5 6-5s6 2 6 5',
  hero: 'M3 4h14v12H3zM6 8h8M7.5 11.5h5',
  heading: 'M5 4v12M15 4v12M5 10h10',
  text: 'M4 5h12M4 9h12M4 13h8',
  links: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0L5 10.8A3 3 0 0 0 9.2 15l1-1',
  image: 'M3 4h14v12H3zM3 13l4-4 3 3 2-2 5 5M13 7.5v.01',
  gallery: 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z',
  split: 'M3 4h6v12H3zM12 6h5M12 10h5M12 14h3',
  cards: 'M3 5h4v10H3zM8 5h4v10H8zM13 5h4v10h-4z',
  stats: 'M4 16V9M10 16V4M16 16v-5',
  quote: 'M5 13c2 0 3-1.5 3-4V6H4v4h2M12 13c2 0 3-1.5 3-4V6h-4v4h2',
  faq: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM8 8a2 2 0 1 1 3 1.7c-.6.4-1 .8-1 1.6M10 14v.01',
  prices: 'M3 10V4h6l8 8-6 6zM6.5 7.5v.01',
  timeline: 'M6 3v14M9 6h7M9 10h7M9 14h5M6 6v.01M6 10v.01M6 14v.01',
  button: 'M3 7h14v6H3zM7 10h6',
  video: 'M3 4h14v12H3zM8.5 7.5v5l4-2.5z',
  embed: 'M7 6l-4 4 4 4M13 6l4 4-4 4M11 4l-2 12',
  posts: 'M4 3h12v14H4zM7 7h6M7 10h6M7 13h3',
  menu: 'M3 6h14M3 10h14M3 14h14',
  pager: 'M8 6l-4 4 4 4M12 6l4 4-4 4',
  callout: 'M3 4h14v12H3zM6.5 4v12',
  code: 'M7 7l-3 3 3 3M13 7l3 3-3 3',
  pay: 'M6 4h6a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H6zM6 10h5',
  chain: 'M10 3l6 3.5v7L10 17l-6-3.5v-7zM10 10l6-3.5M10 10v7M10 10L4 6.5',
  comments: 'M4 4h12v9H9l-4 3v-3H4zM7 7.5h6M7 10h4',
  poll: 'M4 5h4M4 10h9M4 15h6M15 10v.01',
  signin: 'M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3 2.7-5 6-5M14 13l2 2 3-4',
  divider: 'M3 10h14',
  spacer: 'M10 3v14M7 6l3-3 3 3M7 14l3 3 3-3',
  footer: 'M3 13h14M5 16.5h6',
};

export function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export const BlockIcon = ({ type }: { type: BlockType }) => <Icon d={PATHS[type]} />;

export const GLYPHS = {
  undo: 'M7 5L3 9l4 4M3 9h8a5 5 0 0 1 0 10H9',
  redo: 'M13 5l4 4-4 4M17 9H9a5 5 0 0 0 0 10h2',
  desktop: 'M3 4h14v9H3zM7 17h6M10 13v4',
  tablet: 'M5 3h10v14H5zM10 14.5v.01',
  phone: 'M6.5 3h7v14h-7zM10 14.5v.01',
  pages: 'M6 3h8l3 3v11H6zM3 6v11h3',
  design: 'M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.5-1.5 0-.9-.6-1.2-.6-2 0-.8.6-1.5 1.6-1.5H14a3 3 0 0 0 3-3c0-3.3-3.1-6-7-6zM6.5 9.5v.01M9 6.5v.01M12.5 7v.01',
  eye: 'M2.5 10s3-5.5 7.5-5.5 7.5 5.5 7.5 5.5-3 5.5-7.5 5.5S2.5 10 2.5 10zM10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  plus: 'M10 4v12M4 10h12',
  up: 'M10 15V5M6 9l4-4 4 4',
  down: 'M10 5v10M6 11l4 4 4-4',
  trash: 'M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11',
  close: 'M5 5l10 10M15 5L5 15',
  check: 'M4 10.5l4 4 8-9',
  home: 'M3 10l7-6 7 6M5.5 8.5V16h9V8.5',
  post: 'M5 3h10v14H5zM8 7h4M8 10h4M8 13h2',
};
