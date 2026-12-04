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
  /** Absent: this site shows it to everyone. Otherwise it shows it only to its author and the site's moderators; it is public on Dash Platform either way. */
  status?: 'waiting' | 'hidden';
  /** What hides it: a decision on the comment or on its author. */
  hiddenBy?: 'comment' | 'author';
  /** What the viewer can do to it as owner or moderator that would change what the site shows, in this order. */
  can?: ModerationTool[];
}

export type ModerationTool = 'approve' | 'show' | 'hide' | 'unmute' | 'mute';
const TOOLS: Record<ModerationTool, string> = { approve: 'Approve', show: 'Show again', hide: 'Hide', unmute: 'Unmute author', mute: 'Mute author' };

/** Who may comment on the site: everyone, everyone with approval, or only those its owner invited. */
export type Mode = 'open' | 'approve' | 'invited';

export type Status = 'loading' | 'ready' | 'failed' | 'unavailable';

export interface CommentsState {
  title: string;
  status: Status;
  /** Why it failed or is unavailable, in plain words. */
  reason?: string;
  count?: number;
  /** `count` is how many comments the thread holds on Dash Platform, not how many are shown: not all of it was read. */
  countStored?: boolean;
  comments: CommentItem[];
  more: boolean;
  loadingMore?: boolean;
  /** Comments left out because they are in a newer format. */
  newer: number;
  viewer?: Viewer;
  /** The site's comment mode, once read. */
  mode?: Mode;
  /** The viewer is the site's owner or one of its moderators: they see every comment and the tools to decide. */
  moderates?: boolean;
  /** The viewer is listed by the site's owner, so their comments need no approval. */
  listed?: boolean;
  /** A write under way. */
  busy?: string;
  /** What the last write said back, good or bad. */
  notice?: { ok: boolean; text: string };
  replyingTo?: CommentItem;
  now: number;
  look: Look;
}

/**
 * `static`: as published, before the script runs, so nothing can be sent. `still`: in the editor
 * and the builder's preview, where it only has to look right. `live`: run by the page's script.
 */
export type Look = 'static' | 'still' | 'live';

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
  /** The viewer voted, perhaps in a newer format than this page reads. */
  voted?: boolean;
  viewer?: Viewer;
  busy?: string;
  notice?: { ok: boolean; text: string };
  now: number;
  look: Look;
}

export interface LoginState {
  label: string;
  viewer?: Viewer;
  busy?: boolean;
  notice?: { ok: boolean; text: string };
  look: Look;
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
  const seen = new Set<string>();
  // A stack of its own: a long chain of replies to replies must not run the call stack out.
  const visit = (root: CommentItem, rootDepth: 0 | 1): void => {
    const stack: Array<{ comment: CommentItem; depth: 0 | 1 }> = [{ comment: root, depth: rootDepth }];
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { comment, depth } = next;
      if (seen.has(comment.id)) continue;
      seen.add(comment.id);
      out.push({ comment, depth, orphan: depth === 0 && comment.replyTo !== undefined });
      const answers = [...(replies.get(comment.id) ?? [])].sort((a, b) => b.createdAt - a.createdAt);
      for (const reply of answers) stack.push({ comment: reply, depth: 1 });
    }
  };
  for (const comment of comments) if (!(comment.replyTo && ids.has(comment.replyTo))) visit(comment, 0);
  // Replies that answer each other in a ring have no top-level comment to hang from.
  for (const comment of comments) visit(comment, 0);
  return out;
}

function commentView(entry: { comment: CommentItem; depth: 0 | 1; orphan: boolean }, state: CommentsState): Node {
  const { comment } = entry;
  const mine = state.viewer?.identityId === comment.authorId;
  const tools: Node[] = [];
  if (state.look === 'live' && state.status === 'ready') {
    if (!comment.status && (state.mode !== 'invited' || state.listed || !state.viewer)) tools.push(act('Reply', 'reply', comment.id));
    if (mine) tools.push(act('Delete', 'delete', comment.id));
    if (state.moderates && !mine) for (const tool of comment.can ?? []) tools.push(act(TOOLS[tool], tool, tool === 'mute' || tool === 'unmute' ? comment.authorId : comment.id));
  } else if (state.look === 'still') tools.push(h('span', { class: 'dw-a' }, 'Reply'));
  const tag = (() => {
    if (comment.status === 'waiting') return mine && !state.moderates ? 'waiting for approval: this site does not show it to others yet' : 'waiting for approval';
    if (comment.status === 'hidden') return comment.hiddenBy === 'author' ? 'author muted: this site does not show it to visitors' : 'hidden: this site does not show it to visitors';
    return null;
  })();
  return h(
    'li',
    { class: ['dw-cm', entry.depth === 1 && 'dw-re', comment.status === 'hidden' && 'dw-hid', comment.status === 'waiting' && 'dw-wait-cm'].filter(Boolean).join(' '), 'data-id': comment.id },
    h(
      'p',
      { class: 'dw-by' },
      said('b', 'dw-who', comment.name),
      h('time', { datetime: new Date(comment.createdAt).toISOString(), title: new Date(comment.createdAt).toUTCString() }, when(comment.createdAt, state.now)),
      entry.orphan ? h('span', { class: 'dw-tag' }, 'reply to a comment not shown here') : null,
      tag ? h('span', { class: comment.status === 'waiting' ? 'dw-tag dw-pending' : 'dw-tag' }, tag) : null,
    ),
    said('p', 'dw-t', comment.text),
    tools.length > 0 ? h('p', { class: 'dw-tools' }, ...tools) : null,
  );
}

export function commentsHead(state: CommentsState): Node {
  const count = state.count === undefined ? '' : state.countStored ? `${plural(state.count, 'comment')} on Dash Platform` : plural(state.count, 'comment');
  return h('div', { class: 'dw-head' }, state.title ? h('h2', { class: 'dw-h' }, state.title) : null, h('span', { class: 'dw-n' }, count));
}

/** Whether the composer takes a comment: under invited, only from the owner and those listed. */
const closedToViewer = (state: CommentsState): boolean => state.mode === 'invited' && state.viewer !== undefined && !state.listed;

/** What the composer says above its button: who posts, and what happens to a comment under this mode. */
function composerNote(state: CommentsState): Kid {
  if (state.mode === 'invited' && !state.listed) {
    return state.viewer
      ? ['You are signed in as ', said('b', 'dw-who', state.viewer.name), '. This site takes comments only from people its owner invited, so you cannot comment here.']
      : 'Only people the owner of this site invited can comment here. If you were invited, sign in with Dash.';
  }
  const who: Kid = state.viewer ? ['Posting as ', said('b', 'dw-who', state.viewer.name)] : 'You sign in with a Dash name when you post.';
  if (state.mode === 'approve' && !state.listed) return [who, ' Your comment is public on Dash Platform at once; this site shows it once its owner or a moderator approves it.'];
  return who;
}

export function composerAs(state: CommentsState): Node {
  const closed = closedToViewer(state);
  const invitedOnly = state.mode === 'invited' && !state.listed && !state.viewer;
  const button = invitedOnly
    ? h('button', { type: 'button', class: 'dw-btn dw-ghost', 'data-act': state.look === 'live' ? 'signin' : undefined, disabled: state.look === 'static' || state.busy ? '' : undefined }, state.busy ?? 'Sign in')
    : closed
      ? null
      : h('button', { type: 'submit', class: 'dw-btn', disabled: state.look === 'static' || state.status === 'unavailable' || state.busy ? '' : undefined }, state.busy ?? (state.replyingTo ? 'Post reply' : 'Post'));
  return h(
    'div',
    { class: 'dw-as' },
    state.replyingTo ? h('span', { class: 'dw-replying' }, 'Replying to ', said('b', 'dw-who', state.replyingTo.name), ' ', act('Cancel', 'cancel-reply')) : h('span', null, composerNote(state)),
    button,
  );
}

export function composer(state: CommentsState): Node {
  const off = state.look === 'static' || state.status === 'unavailable' || closedToViewer(state) || (state.mode === 'invited' && !state.listed && !state.viewer);
  return h(
    'form',
    { class: 'dw-form', 'data-act': 'post' },
    h('textarea', { class: 'dw-in', name: 'text', rows: '3', 'aria-label': 'Your comment', maxlength: '2000', placeholder: 'Add a comment', disabled: off ? '' : undefined }),
    composerAs(state),
  );
}

export function commentsBody(state: CommentsState): Node {
  const status = (() => {
    if (state.status === 'loading') return [h('p', { class: 'dw-wait' }, 'Reading comments from Dash Platform…'), ...skeleton(3)];
    if (state.status === 'failed') return [h('div', { class: 'dw-empty' }, h('p', null, state.reason ?? 'Comments could not be read from Dash Platform just now.'), act('Try again', 'retry', undefined, { class: 'dw-btn dw-ghost' }))];
    if (state.status === 'unavailable') return [h('div', { class: 'dw-empty' }, h('p', null, state.reason ?? 'Comments are not available here.'))];
    if (state.comments.length === 0) return [h('div', { class: 'dw-empty' }, h('p', null, state.mode === 'invited' ? 'No comments yet.' : 'No comments yet. Be the first.'))];
    return [h('ol', { class: 'dw-list' }, ...threadOrder(state.comments).map((entry) => commentView(entry, state)))];
  })();
  const waiting = state.moderates ? state.comments.filter((comment) => comment.status === 'waiting').length : 0;
  return h(
    'div',
    { class: 'dw-body', 'aria-busy': state.status === 'loading' || state.loadingMore ? 'true' : undefined, 'aria-live': 'polite' },
    notice(state.notice),
    waiting > 0
      ? h('p', { class: 'dw-queue' }, `${plural(waiting, 'comment waits', 'comments wait')} for approval. This site shows ${waiting === 1 ? 'it' : 'them'} only to its author and its moderators until approved; ${waiting === 1 ? 'it is' : 'they are'} public on Dash Platform all the same.`)
      : null,
    ...status,
    state.newer > 0 ? h('p', { class: 'dw-note' }, `${plural(state.newer, 'comment needs', 'comments need')} a newer version of this page to be shown.`) : null,
    state.status === 'ready' && state.more ? act(state.loadingMore ? 'Reading…' : 'Show more comments', 'more', undefined, { class: 'dw-btn dw-ghost dw-more', disabled: state.loadingMore || state.look !== 'live' ? '' : undefined }) : null,
    h('p', { class: 'dw-note' }, 'Comments are signed with Dash names and public on Dash Platform, whatever this site shows.'),
  );
}

export const commentsParts = (state: CommentsState): Kid[] => [commentsHead(state), composer(state), commentsBody(state)];

function optionView(state: PollState, index: number, total: number, open: boolean): Node {
  const count = state.counts?.[index];
  const share = count !== undefined && total > 0 ? Math.round((count / total) * 100) : 0;
  const mine = state.mine === index;
  const voting = open && state.mine === undefined && !state.voted && state.status === 'ready' && state.look === 'live' && !state.busy;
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
        ? h('div', { class: 'dw-empty' }, h('p', null, 'This poll opens when its site is published with it.'), state.look === 'live' ? act('Check again', 'retry', undefined, { class: 'dw-btn dw-ghost' }) : null)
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
    state.mine === undefined && state.voted ? h('p', { class: 'dw-note' }, 'You voted in this poll from a newer version of this page, so this one does not show or count your vote.') : null,
    state.mine === undefined && !state.voted && open && state.status === 'ready' && state.look === 'live' ? h('p', { class: 'dw-note' }, 'Choose an option to vote. You sign in with a Dash name when you vote.') : null,
    h('p', { class: 'dw-note' }, 'One vote per Dash identity, however many names it has. Identities cost little, so a poll shows sentiment, not a count of people.'),
  ];
}

export function loginParts(state: LoginState): Kid[] {
  if (state.viewer) {
    return [h('p', { class: 'dw-in-as' }, 'Signed in as ', said('b', 'dw-who', state.viewer.name), ' ', act('Sign out', 'signout', undefined, { disabled: state.look === 'static' ? '' : undefined })), notice(state.notice)];
  }
  return [
    h('button', { type: 'button', class: 'dw-btn', 'data-act': state.look === 'live' ? 'signin' : undefined, disabled: state.busy || state.look === 'static' ? '' : undefined }, state.busy ? 'Signing in…' : state.label || 'Sign in with Dash'),
    notice(state.notice),
  ];
}

/** The sign-in and confirm dialog the page draws over itself. */
export type DialogState =
  | { kind: 'signin'; step: 'connecting' | 'code'; uri?: string; qr?: { size: number; path: string }; status: string; left?: string; error?: string; site: string; origin: string }
  | { kind: 'answered'; names: string[]; identityId: string; allowance: string; until: string; site: string; origin: string }
  | { kind: 'checking'; title: string }
  | { kind: 'review'; title: string; verb: string; facts: Array<[string, string]>; cost: string; refusal?: string }
  | { kind: 'working'; title: string; text: string }
  | { kind: 'failed'; title: string; text: string; retry: boolean };

const close = (label = 'Cancel'): Node => h('button', { type: 'button', class: 'dw-btn dw-ghost', 'data-act': 'close' }, label);

export function dialogParts(state: DialogState): Kid[] {
  switch (state.kind) {
    case 'signin':
      return [
        h('h2', { class: 'dw-dh' }, 'Sign in with your Dash wallet'),
        h('p', null, 'Scan the code with DashPay, or open DashPay on this device. It asks you to approve one key for ', said('b', 'dw-who', state.site), ', which ', said('code', 'dw-origin', state.origin), ' keeps in this browser.'),
        h(
          'p',
          { class: 'dw-note' },
          'On any Dash Site, until it runs out, the key can comment, reply, vote and delete your comments. Where you are a moderator it can also hide, approve and mute. On a site you own it can also change who may comment and open polls, which can never be taken down. It cannot publish or replace a site, and it spends your credit only on what it writes, up to its limit.',
        ),
        h(
          'div',
          { class: 'dw-wallet' },
          state.qr && state.uri
            ? h('a', { class: 'dw-qr', href: state.uri, 'aria-label': 'Sign-in code for DashPay' }, h('svg', { viewBox: `0 0 ${state.qr.size} ${state.qr.size}`, 'shape-rendering': 'crispEdges', 'aria-hidden': 'true' }, h('path', { d: state.qr.path, fill: '#000' })))
            : h('span', { class: 'dw-qr dw-qr-wait', 'aria-hidden': 'true' }),
          h(
            'div',
            { class: 'dw-wallet-side' },
            state.uri ? h('a', { class: 'dw-btn', href: state.uri }, 'Open in DashPay') : null,
            h('p', { class: 'dw-status', role: 'status' }, state.status),
            state.left ? h('p', { class: 'dw-note' }, state.left) : null,
            state.error ? h('p', { class: 'dw-bad', role: 'alert' }, state.error) : null,
          ),
        ),
        h('p', { class: 'dw-note' }, 'Proposed: a limit of 0.01 DASH and 30 days. Your wallet shows both, and you can change them there. The site that keeps the key can use it for all of the above, so sign in only on a site you trust. Sign out here to delete it.'),
        h('div', { class: 'dw-acts' }, close()),
      ];
    case 'answered':
      return [
        h('h2', { class: 'dw-dh' }, 'Is this you?'),
        h('p', null, 'Your wallet answered as ', state.names.length > 0 ? said('b', 'dw-who', state.names.map((label) => `${label}.dash`).join(', ')) : 'an identity with no Dash name', '.'),
        h('dl', { class: 'dw-facts' }, h('dt', null, 'Identity'), h('dd', null, h('code', null, state.identityId)), h('dt', null, 'Allowance'), h('dd', null, `${state.allowance} until ${state.until}`)),
        state.names.length > 1
          ? h('label', { class: 'dw-pick' }, 'Write as ', h('select', { class: 'dw-sel', name: 'name' }, ...state.names.map((label) => h('option', { value: label }, `${label}.dash`))))
          : null,
        state.names.length === 0 ? h('p', { class: 'dw-note' }, 'Comments and votes are signed with a Dash name. Register one in your wallet to write here.') : null,
        h('div', { class: 'dw-acts' }, h('button', { type: 'button', class: 'dw-btn', 'data-act': 'keep' }, 'Yes, keep me signed in'), h('button', { type: 'button', class: 'dw-btn dw-ghost', 'data-act': 'not-me' }, 'This is not me')),
        h('p', { class: 'dw-note' }, ['If you did not just approve this in your own wallet, someone else saw the code: choose "This is not me". ', said('code', 'dw-origin', state.origin), ' keeps the key in this browser until it expires or you sign out.']),
      ];
    case 'checking':
      return [h('h2', { class: 'dw-dh' }, state.title), h('p', { class: 'dw-status', role: 'status' }, 'Reading what this touches from Dash Platform…'), h('div', { class: 'dw-acts' }, close())];
    case 'review':
      return [
        h('h2', { class: 'dw-dh' }, state.title),
        h('dl', { class: 'dw-facts' }, ...state.facts.flatMap(([term, value]) => [h('dt', null, term), h('dd', null, said('span', 'dw-said', value))])),
        h('p', { class: 'dw-note' }, state.cost),
        state.refusal ? h('p', { class: 'dw-bad', role: 'alert' }, state.refusal) : null,
        h('div', { class: 'dw-acts' }, state.refusal ? null : h('button', { type: 'button', class: 'dw-btn', 'data-act': 'confirm' }, state.verb), close(state.refusal ? 'Close' : 'Cancel')),
      ];
    case 'working':
      return [h('h2', { class: 'dw-dh' }, state.title), h('p', { class: 'dw-status', role: 'status' }, state.text)];
    case 'failed':
      return [
        h('h2', { class: 'dw-dh' }, state.title),
        h('p', { class: 'dw-bad', role: 'alert' }, state.text),
        h('div', { class: 'dw-acts' }, state.retry ? h('button', { type: 'button', class: 'dw-btn', 'data-act': 'retry-write' }, 'Try again') : null, close('Close')),
      ];
  }
}

const DAY = 86_400_000;
/** The time the samples are drawn at: a fixed one, so that the editor's preview reads the same on every refresh. */
export const SAMPLE_NOW = Date.UTC(2026, 0, 15, 12);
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
