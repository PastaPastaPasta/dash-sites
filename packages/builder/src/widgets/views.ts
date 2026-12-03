/**
 * What the comments, poll and sign-in widgets look like in each state, as plain trees. The builder
 * writes them as HTML (the loading state a page is published with, and the samples the editor
 * shows); the page's script turns the same trees into DOM. Text from Platform only ever becomes a
 * text node, and each run of it is isolated for bidirectional text.
 */

export type Attrs = Record<string, string | undefined>;
export interface Node {
  tag: string;
  attrs: Attrs;
  children: Kid[];
}
export type Kid = string | Node | null | undefined | false | Kid[];

export function h(tag: string, attrs: Attrs | null, ...children: Kid[]): Node {
  return { tag, attrs: attrs ?? {}, children };
}

export interface Viewer {
  name: string;
  identityId: string;
}

export interface CommentItem {
  id: string;
  /** As written: `Alice.dash`. */
  name: string;
  authorId: string;
  text: string;
  createdAt: number;
  replyTo?: string;
  /** Shown only to the site's owner: hidden from visitors, by a hide of the comment or of its author. */
  hidden?: { by: 'comment' | 'author'; hideId: string };
}

export type Status = 'loading' | 'ready' | 'failed' | 'unavailable';

export interface CommentsState {
  title: string;
  status: Status;
  /** Why it failed or is unavailable, in plain words. */
  reason?: string;
  count?: number;
  comments: CommentItem[];
  more: boolean;
  loadingMore?: boolean;
  /** Comments left out because they are in a newer format. */
  newer: number;
  viewer?: Viewer;
  /** The viewer wrote the site record, so they see hidden comments and the tools to hide. */
  owner?: boolean;
  /** A write under way in the write site's tab. */
  busy?: string;
  /** What the last write said back, good or bad. */
  notice?: { ok: boolean; text: string };
  replyingTo?: CommentItem;
  now: number;
  mode: Mode;
}

/**
 * `static`: as published, before the script runs, so nothing can be sent. `still`: in the editor
 * and the builder's preview, where it only has to look right. `live`: run by the page's script.
 */
export type Mode = 'static' | 'still' | 'live';

export interface PollState {
  status: Status | 'missing';
  reason?: string;
  question: string;
  options: string[];
  counts?: number[];
  closesAt?: number;
  closed?: boolean;
  /** The option the viewer chose, when known. */
  mine?: number;
  viewer?: Viewer;
  busy?: string;
  notice?: { ok: boolean; text: string };
  now: number;
  mode: Mode;
}

export interface LoginState {
  label: string;
  viewer?: Viewer;
  busy?: boolean;
  notice?: { ok: boolean; text: string };
  mode: Mode;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A day as `Mar 4, 2026`, in UTC so that it reads the same everywhere. */
export function day(ms: number): string {
  const date = new Date(ms);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** How long ago, for a comment: `just now`, `5 min ago`, `3 h ago`, `yesterday`, `4 days ago`, then the day. */
export function when(ms: number, now: number): string {
  const seconds = Math.max(0, (now - ms) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86_400);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return day(ms);
}

/** `Closes in 3 days`, or `Closed on Dec 31, 2026`. */
export function closing(closesAt: number, now: number, closed: boolean): string {
  if (closed || now >= closesAt) return `Closed on ${day(closesAt - 1)}`;
  const seconds = (closesAt - now) / 1000;
  if (seconds < 3600) return `Closes in ${plural(Math.max(1, Math.ceil(seconds / 60)), 'minute')}`;
  if (seconds < 86_400) return `Closes in ${plural(Math.ceil(seconds / 3600), 'hour')}`;
  return `Closes in ${plural(Math.ceil(seconds / 86_400), 'day')}`;
}

/** Text from Platform: a text node in an isolated run. */
const said = (tag: string, cls: string, text: string): Node => h(tag, { class: cls, dir: 'auto' }, text);
const act = (label: string, action: string, id?: string, extra: Attrs = {}): Node => h('button', { type: 'button', class: 'dw-a', 'data-act': action, 'data-id': id, ...extra }, label);
const notice = (value: { ok: boolean; text: string } | undefined): Node | null => (value ? h('p', { class: value.ok ? 'dw-ok' : 'dw-bad', role: value.ok ? 'status' : 'alert' }, value.text) : null);
const skeleton = (rows: number): Node[] => Array.from({ length: rows }, () => h('div', { class: 'dw-sk', 'aria-hidden': 'true' }, h('i', null), h('i', null), h('i', null)));

/** The comments in the order shown: each top-level comment, then the replies to it, oldest first. */
export function threadOrder(comments: CommentItem[]): Array<{ comment: CommentItem; depth: 0 | 1; orphan: boolean }> {
  const ids = new Set(comments.map((comment) => comment.id));
  const replies = new Map<string, CommentItem[]>();
  for (const comment of comments) {
    if (comment.replyTo && ids.has(comment.replyTo)) {
      const list = replies.get(comment.replyTo) ?? [];
      list.push(comment);
      replies.set(comment.replyTo, list);
    }
  }
  const out: Array<{ comment: CommentItem; depth: 0 | 1; orphan: boolean }> = [];
  const visit = (comment: CommentItem, depth: 0 | 1): void => {
    out.push({ comment, depth, orphan: depth === 0 && comment.replyTo !== undefined });
    for (const reply of [...(replies.get(comment.id) ?? [])].sort((a, b) => a.createdAt - b.createdAt)) visit(reply, 1);
  };
  for (const comment of comments) if (!(comment.replyTo && ids.has(comment.replyTo))) visit(comment, 0);
  return out;
}

function commentView(entry: { comment: CommentItem; depth: 0 | 1; orphan: boolean }, state: CommentsState): Node {
  const { comment } = entry;
  const mine = state.viewer?.identityId === comment.authorId;
  const tools: Node[] = [];
  if (state.mode === 'live' && state.status === 'ready') {
    if (!comment.hidden) tools.push(act('Reply', 'reply', comment.id));
    if (mine) tools.push(act('Delete', 'delete', comment.id));
    if (state.owner && !mine) {
      if (comment.hidden) tools.push(act(comment.hidden.by === 'author' ? 'Unmute author' : 'Show again', 'unhide', comment.hidden.hideId));
      else tools.push(act('Hide', 'hide', comment.id), act('Mute author', 'mute', comment.authorId));
    }
  } else if (state.mode === 'still') tools.push(h('span', { class: 'dw-a' }, 'Reply'));
  return h(
    'li',
    { class: ['dw-cm', entry.depth === 1 && 'dw-re', comment.hidden && 'dw-hid'].filter(Boolean).join(' '), 'data-id': comment.id },
    h(
      'p',
      { class: 'dw-by' },
      said('b', 'dw-who', comment.name),
      h('time', { datetime: new Date(comment.createdAt).toISOString(), title: new Date(comment.createdAt).toUTCString() }, when(comment.createdAt, state.now)),
      entry.orphan ? h('span', { class: 'dw-tag' }, 'reply to a comment not shown here') : null,
      comment.hidden ? h('span', { class: 'dw-tag' }, comment.hidden.by === 'author' ? 'author muted: visitors do not see this' : 'hidden: visitors do not see this') : null,
    ),
    said('p', 'dw-t', comment.text),
    tools.length > 0 ? h('p', { class: 'dw-tools' }, ...tools) : null,
  );
}

export function commentsHead(state: CommentsState): Node {
  return h('div', { class: 'dw-head' }, state.title ? h('h2', { class: 'dw-h' }, state.title) : null, h('span', { class: 'dw-n' }, state.count === undefined ? '' : plural(state.count, 'comment')));
}

export function composerAs(state: CommentsState): Node {
  const who = state.viewer ? ['Posting as ', said('b', 'dw-who', state.viewer.name)] : ['You sign in with a Dash name when you post.'];
  return h(
    'div',
    { class: 'dw-as' },
    state.replyingTo ? h('span', { class: 'dw-replying' }, 'Replying to ', said('b', 'dw-who', state.replyingTo.name), ' ', act('Cancel', 'cancel-reply')) : h('span', null, ...who),
    h('button', { type: 'submit', class: 'dw-btn', disabled: state.mode === 'static' || state.status === 'unavailable' || state.busy ? '' : undefined }, state.busy ?? (state.replyingTo ? 'Post reply' : 'Post')),
  );
}

export function composer(state: CommentsState): Node {
  return h(
    'form',
    { class: 'dw-form', 'data-act': 'post' },
    h('textarea', { class: 'dw-in', name: 'text', rows: '3', 'aria-label': 'Your comment', maxlength: '2000', placeholder: 'Add a comment', disabled: state.mode === 'static' || state.status === 'unavailable' ? '' : undefined }),
    composerAs(state),
  );
}

export function commentsBody(state: CommentsState): Node {
  const status = (() => {
    if (state.status === 'loading') return [h('p', { class: 'dw-wait' }, 'Reading comments from Dash Platform…'), ...skeleton(3)];
    if (state.status === 'failed') return [h('div', { class: 'dw-empty' }, h('p', null, state.reason ?? 'Comments could not be read from Dash Platform just now.'), act('Try again', 'retry', undefined, { class: 'dw-btn dw-ghost' }))];
    if (state.status === 'unavailable') return [h('div', { class: 'dw-empty' }, h('p', null, state.reason ?? 'Comments are not available here.'))];
    if (state.comments.length === 0) return [h('div', { class: 'dw-empty' }, h('p', null, 'No comments yet. Be the first.'))];
    return [h('ol', { class: 'dw-list' }, ...threadOrder(state.comments).map((entry) => commentView(entry, state)))];
  })();
  return h(
    'div',
    { class: 'dw-body', 'aria-busy': state.status === 'loading' || state.loadingMore ? 'true' : undefined, 'aria-live': 'polite' },
    notice(state.notice),
    ...status,
    state.newer > 0 ? h('p', { class: 'dw-note' }, `${plural(state.newer, 'comment needs', 'comments need')} a newer version of this page to be shown.`) : null,
    state.status === 'ready' && state.more ? act(state.loadingMore ? 'Reading…' : 'Show more comments', 'more', undefined, { class: 'dw-btn dw-ghost dw-more', disabled: state.loadingMore || state.mode !== 'live' ? '' : undefined }) : null,
    h('p', { class: 'dw-note' }, 'Comments are signed with Dash names and kept on Dash Platform.'),
  );
}

export const commentsParts = (state: CommentsState): Kid[] => [commentsHead(state), composer(state), commentsBody(state)];

function optionView(state: PollState, index: number, total: number, open: boolean): Node {
  const count = state.counts?.[index];
  const share = count !== undefined && total > 0 ? Math.round((count / total) * 100) : 0;
  const mine = state.mine === index;
  const voting = open && state.mine === undefined && state.status === 'ready' && state.mode === 'live' && !state.busy;
  const known = count !== undefined;
  return h(
    voting ? 'button' : 'div',
    { class: ['dw-opt', mine && 'dw-mine'].filter(Boolean).join(' '), ...(voting ? { type: 'button', 'data-act': 'vote', 'data-id': String(index) } : {}), style: `--w:${known ? share : 0}%` },
    h('span', { class: 'dw-bar', 'aria-hidden': 'true' }),
    said('span', 'dw-lab', state.options[index] ?? ''),
    h('span', { class: 'dw-pc' }, known ? `${share}%` : state.status === 'loading' ? '' : '–'),
    mine ? h('span', { class: 'dw-tag' }, 'your vote') : null,
  );
}

export function pollParts(state: PollState): Kid[] {
  const total = state.counts?.reduce((sum, count) => sum + count, 0) ?? 0;
  const closed = state.closed === true || (state.closesAt !== undefined && state.now >= state.closesAt);
  const open = !closed;
  const meta = [state.counts ? plural(total, 'vote') : '', state.closesAt !== undefined ? closing(state.closesAt, state.now, closed) : 'Open, with no closing date'].filter(Boolean).join(' · ');
  const status =
    state.status === 'failed'
      ? h('div', { class: 'dw-empty' }, h('p', null, state.reason ?? 'The poll could not be read from Dash Platform just now.'), act('Try again', 'retry', undefined, { class: 'dw-btn dw-ghost' }))
      : state.status === 'missing'
        ? h('p', { class: 'dw-note' }, 'This poll opens when its site is published with it.')
        : state.status === 'unavailable'
          ? h('p', { class: 'dw-note' }, state.reason ?? 'Polls are not available here.')
          : null;
  return [
    said('h3', 'dw-q', state.question),
    h('div', { class: 'dw-opts', 'aria-busy': state.status === 'loading' ? 'true' : undefined, 'aria-live': 'polite' }, ...state.options.map((_, index) => optionView(state, index, total, open))),
    status,
    notice(state.notice),
    state.busy ? h('p', { class: 'dw-note', role: 'status' }, state.busy) : null,
    state.status === 'loading' ? h('p', { class: 'dw-meta' }, 'Reading the votes from Dash Platform…') : state.status === 'ready' ? h('p', { class: 'dw-meta' }, meta) : null,
    state.mine === undefined && open && state.status === 'ready' && state.mode === 'live' ? h('p', { class: 'dw-note' }, 'Choose an option to vote. You sign in with a Dash name when you vote.') : null,
    h('p', { class: 'dw-note' }, 'One vote per Dash name. Names cost little, so a poll shows sentiment, not a count of people.'),
  ];
}

export function loginParts(state: LoginState): Kid[] {
  if (state.viewer) {
    return [h('p', { class: 'dw-in-as' }, 'Signed in as ', said('b', 'dw-who', state.viewer.name), ' ', act('Sign out', 'signout', undefined, { disabled: state.mode === 'static' ? '' : undefined })), notice(state.notice)];
  }
  return [
    h('button', { type: 'button', class: 'dw-btn', 'data-act': state.mode === 'live' ? 'signin' : undefined, disabled: state.busy || state.mode === 'static' ? '' : undefined }, state.busy ? 'Waiting for the sign-in tab…' : state.label || 'Sign in with Dash'),
    notice(state.notice),
  ];
}

const DAY = 86_400_000;
/** Invented comments for the editor and the preview, so that a Comments block looks as it will. */
export function sampleComments(now: number): CommentItem[] {
  const id = (n: number): string => `sample-${n}`;
  return [
    { id: id(1), name: 'Mirela.dash', authorId: 'a', text: 'This is exactly what I was looking for. Bookmarked, and I will be back for the next one.', createdAt: now - 3 * 3600_000 },
    { id: id(2), name: 'kofi-builds.dash', authorId: 'b', text: 'Thank you! The second part is coming next week.', createdAt: now - 2 * 3600_000, replyTo: id(1) },
    { id: id(3), name: 'Jun.dash', authorId: 'c', text: 'Is there a way to get these by mail? I keep missing them.', createdAt: now - 2 * DAY },
  ];
}

export const SAMPLE_COUNTS = [14, 9, 4];
