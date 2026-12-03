import { MAX_PAGES, MAX_POSTS, newBlock, newPage, newPost, slugify, tidyPageModel, type Block, type Page, type PageModel, type Post } from './model.js';

/** Which page or post of a model is meant: its kind and its place in that list. */
export interface At {
  kind: 'page' | 'post';
  index: number;
}

export const entryAt = (model: PageModel, at: At): Page | Post | undefined => (at.kind === 'page' ? model.pages[at.index] : model.posts[at.index]);

/** The model with the page or post at `at` replaced. */
export function withEntry(model: PageModel, at: At, entry: Partial<Page & Post> & { blocks: Block[] }): PageModel {
  const replace = <T>(list: T[]): T[] => list.map((old, index) => (index === at.index ? ({ ...old, ...entry } as T) : old));
  return tidyPageModel(at.kind === 'page' ? { ...model, pages: replace(model.pages) } : { ...model, posts: replace(model.posts) });
}

/** Adds a page after the last one. Returns the model and where the new page is. */
export function addPage(model: PageModel, title = 'New page'): { model: PageModel; at: At } | undefined {
  if (model.pages.length >= MAX_PAGES) return undefined;
  const home = model.pages.length === 0;
  const page = newPage(home ? '/' : `/${slugify(title) || 'page'}`, home ? '' : title, home ? [] : [newBlock('heading', { text: title }), newBlock('text', { body: '<p>Write something here.</p>' })]);
  const next = tidyPageModel({ ...model, pages: [...model.pages, page] });
  return { model: next, at: { kind: 'page', index: next.pages.length - 1 } };
}

const listsPosts = (page: Page): boolean => page.blocks.some((block) => block.type === 'posts');

/**
 * Adds a post dated `today` (`YYYY-MM-DD`). A site that lists its posts nowhere gets a Blog page
 * that does, so the post can be found.
 */
export function addPost(model: PageModel, today: string, title = 'A new post'): { model: PageModel; at: At; addedBlog: boolean } | undefined {
  if (model.posts.length >= MAX_POSTS) return undefined;
  const post = newPost(slugify(title) || 'post', title, [newBlock('text', { body: '<p>Write your post here.</p>' })], { date: today });
  const addedBlog = !model.pages.some(listsPosts) && model.pages.length < MAX_PAGES;
  const home = model.pages.length === 0 ? [newPage('/', '', [newBlock('posts', { title: 'Posts' })])] : model.pages;
  const pages = addedBlog && model.pages.length > 0 ? [...home, newPage('/blog', 'Blog', [newBlock('heading', { text: 'Blog' }), newBlock('posts')])] : home;
  const next = tidyPageModel({ ...model, pages, posts: [...model.posts, post] });
  return { model: next, at: { kind: 'post', index: next.posts.length - 1 }, addedBlog };
}

/** Removes a page or a post. The home page stays. */
export function removeEntry(model: PageModel, at: At): PageModel {
  if (at.kind === 'page' && at.index === 0) return model;
  const without = <T>(list: T[]): T[] => list.filter((_, index) => index !== at.index);
  return tidyPageModel(at.kind === 'page' ? { ...model, pages: without(model.pages) } : { ...model, posts: without(model.posts) });
}

/** Moves a page one place up (`-1`) or down (`1`) in the menu. The home page stays first. */
export function movePage(model: PageModel, index: number, by: -1 | 1): PageModel {
  const to = index + by;
  if (index < 1 || to < 1 || to >= model.pages.length) return model;
  const pages = [...model.pages];
  [pages[index], pages[to]] = [pages[to] as Page, pages[index] as Page];
  return tidyPageModel({ ...model, pages });
}
