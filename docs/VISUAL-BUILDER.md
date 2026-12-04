# Visual site builder and Dash widgets

Status, 2026-12-02: the builder makes whole sites ([§10](#10-what-the-builder-makes-now)):
templates, several pages, a blog that pages itself, 30 blocks, pictures and
video at an address, embeds, and fetching a site from an address. Two Dash
blocks need no contract and are live: a payment request, and network numbers
read from Platform nodes. Milestone 1 (the block editor, §5.1) and files kept
outside Platform ([BULK-STORAGE.md](BULK-STORAGE.md)) were built before.
Comments, polls and signing in (§5.2 to §5.5, milestones 2 and 3) are built
and run end to end **on testnet**, on version 2 of their design (2026-12-03):
a read-only contract, moderation set by each site, and no write site: each
site signs its visitors' writes in the page ([SOCIAL.md](SOCIAL.md) §9).
Mainnet (milestone 4) waits for the decisions in SOCIAL.md §8. The open calls
are listed in [§8](#8-decisions-wanted).

Decided in review (Pasta, 2026-11-25): the shell that loads sites stays
simple and unchanging, so that others can run it. It serves no widget code.
Widget code is kept on Dash Platform and committed there. §5.2 and §5.4 are
written to that rule; the first draft had the shell host serve the widgets.

Today a site is either one page written in a form (title, tagline, Markdown,
links, three looks) or a folder of code someone wrote elsewhere and uploaded.
The goal is a builder where people assemble a site by pointing and typing,
and can drop in things only Dash can do: comments signed with a Dash
username, polls with one vote per username.

## Recommendation

1. **Embed [Puck](https://github.com/puckeditor/puck) (MIT) as the editor**
   in the existing builder, in place of the "Write a page" form. Puck supplies
   the editing surface (drag and drop, click-to-edit text, undo, a field
   panel, a phone layout). We supply the blocks, the themes and the code that
   turns a page into HTML, so we decide every byte that is stored.
2. **Keep "Upload a site" as the free-form path.** Anything Framer, Carrd,
   Publii, Webflow or a developer can export as static files already
   publishes through it.
3. **Make widgets independent of the editor.** A widget is one HTML tag
   (`<dash-comments>`, `<dash-poll>`). The builder inserts it from a block;
   an uploaded or hand-written site adds the same tag by hand.
4. **Keep all widget code on Dash Platform, and leave the shell alone.** The
   scripts that show comments, sign in and write are stored in the site
   itself.
5. **One new data contract for widget data**, separate from the `dash-sites`
   contract, in which Dash Platform itself checks who may write what.
6. **Start small.** Milestone 1 is the editor with eight blocks on the
   testnet builder: no widgets, no contract, nothing on mainnet.

Widgets need the SDK in the page, and it is too large to store in every site.
A site now takes it from npm by hash instead (see
[§5.4](#54-the-sdk-by-hash-from-npm)), which was the one addition to the
shell this plan needed.

## 1. What a builder must satisfy here

| Constraint | Where it comes from |
| --- | --- |
| Runs as static files in the browser, with no account and no server | The builder is static files at `dash.site/new`; there is no publishing server |
| Passes the builder's Content-Security-Policy: scripts from its own host only, no `eval`, no third-party requests | `packages/builder/build.mjs`; the page holds a key that can publish |
| Output is plain static files, and small | Storage is paid once at about 0.32 DASH per MB (0.285 per MB of bytes plus 0.0005 per 14.7 KB chunk), and every site starts at about 0.002 DASH for its record and its first two chunks |
| Extensible with our own blocks | Comments, polls and whatever follows |
| MIT-compatible licence | The repository is MIT |
| Usable on a phone | Sign-in is a mobile wallet; on a phone the builder already hands off to the wallet app |

## 2. Options surveyed

Versions and licences are from npm and GitHub on 2026-11-25.

| | Licence | What it is | Verdict |
| --- | --- | --- | --- |
| Carrd, Framer, Webflow, Wix | closed, hosted | Polished builders that host the result themselves | Cannot be embedded or extended. Their static exports can be uploaded today. |
| [Publii](https://github.com/GetPublii/Publii) 0.48 | GPL-3.0 | Desktop app (Electron) that generates a blog from themes | Not a web page, and GPL. A good fit for blogs as a separate tool: its output folder publishes through the CLI or upload. A plugin that inserts the comments tag is cheap to add later. |
| [GrapesJS](https://github.com/GrapesJS/grapesjs) 0.23.9 | BSD-3-Clause | Free-form HTML/CSS page editor, framework-free, large plugin ecosystem | The runner-up. Prototyped; see §3. |
| [Silex](https://github.com/silexlabs/Silex) 3.10 | AGPL-3.0 | GrapesJS plus a Node server for storage and hosting connectors | Needs a server and is AGPL. |
| [Webstudio](https://github.com/webstudio-is/webstudio) | AGPL-3.0 | Webflow-like, with a server and a database | Needs a server and is AGPL. |
| [Puck](https://github.com/puckeditor/puck) 0.24.2 (`@puckeditor/core`) | MIT | Block editor for React: you write the blocks, it provides the editor | **Recommended.** Prototyped; see §3. |
| [Craft.js](https://github.com/prevwong/craft.js) 0.2.12 | MIT | Toolkit for building your own editor in React | Last release February 2025; we would be building most of the editor. |
| [VvvebJs](https://github.com/givanz/VvvebJs) 2.0 | Apache-2.0 | Bootstrap 5 page builder | Output depends on Bootstrap's stylesheet, paid for by every site. |
| [Editor.js](https://github.com/codex-team/editor.js) | Apache-2.0 | Block text editor | Writes articles, not pages. Could back a blog block later. |
| Growing the current form ourselves | n/a | Add a section list to `template.ts` | No dependency and trivially phone-friendly, but we would write drag and drop, undo, inline editing and the field UI that Puck already has. The fallback if Puck disappoints. |

The real choice is between two kinds of editor:

- **Free-form (GrapesJS)**: the user edits HTML elements and CSS properties
  directly. Anything is possible. The output is whatever the user made, the
  stock interface exposes margins, flexbox and selectors, and there is no
  phone layout.
- **Blocks (Puck)**: the user stacks sections and fills in fields. Less is
  possible. Every page is built from markup we wrote, so it is small,
  responsive and accessible by construction, and a widget is one more block.

Sites under a DPNS name are mostly personal and project pages, which is what
Carrd serves with a block model. People who want free-form design keep the
upload path, with any tool they like.

## 3. What the prototypes measured

Two throwaway pages, one per engine, each building the same reference page (a
picture, a heading, a tagline, a 75-word paragraph, four links, three columns,
a poll tag, a comments tag, a footer). Both ran in headless Chromium, served
with the exact Content-Security-Policy of `dash.site/new`, at 1280×800 and at
390×844 with touch. Sizes are brotli quality 11.

| | GrapesJS 0.23.9 | Puck 0.24.2 + React 19 |
| --- | --- | --- |
| Editor script | 1.15 MB, 239 KB compressed | 1.28 MB, 321 KB compressed |
| Editor stylesheet | 61 KB, 11 KB compressed | 117 KB, 14 KB compressed |
| Under the builder's CSP | Runs. Its toolbar icons are a font fetched from cdnjs, which the policy blocks, so the icons are blank until bundled locally | Runs, no violations (using its `no-external.css`) |
| Requests to other hosts | cdnjs (icon font). With default settings it also POSTs the page's host name and its version to `app.grapesjs.com`; `telemetry: false` turns that off | None |
| At phone width | The desktop layout squeezed: the side panel is about 60 px wide, with no adaptation | Adapts: canvas on top, Blocks / Outline / Fields tabs below; tapping a block selects it and opens its fields |
| Reference page, published HTML and CSS | 2.8 KB, 972 B compressed | 2.3 KB, 943 B compressed |
| What a later edit needs | Its project file: 5.5 KB, 1.3 KB compressed (larger than the page) | Our page model: 1.5 KB, 596 B compressed |
| Reopening from the published HTML alone | Widget tags came back as widgets. The CSS came back rewritten into longhand (1.2 KB became 2.6 KB) and the body's styles were lost, so a republish changes bytes that were already paid for | Not applicable: the model is the source, the HTML is derived |
| How output grows | One CSS rule per styled element: four identical link styles are four rules | One shared stylesheet per theme; a fifth link adds only its own text |
| Inside a sandboxed frame (no access to the page holding the key) | Not tested | Works with Puck's inline preview; fails with Puck's own nested preview frame |

The prototype pages were throwaway and are not part of this change. What they
do not show: drag and drop on a real phone (only tap and field
editing were exercised, in emulated touch), Safari and Firefox, long pages,
and how the stock GrapesJS interface could be reshaped with effort. For one
text page the two outputs cost the same, so output bytes do not decide this.
The phone layout, the absence of outside requests, the predictable output and
the size of the editing state do.

## 4. Why Puck, and what it costs

For:

- MIT and active (0.24.2 was released on 2026-11-23; 13.7k stars). The
  editor calls no service.
- A block is a small object: its fields and a render function. The
  prototype's comments block is five lines.
- Text is edited in place on the canvas, checked in the prototype.
- We own the output. The same render functions draw the canvas and produce
  the published HTML, so what is edited is what is stored.
- The page model is a short JSON list of blocks. It is ours, versioned by us,
  and can be read without Puck.

Against:

- **It is pre-1.0** and renamed its package this year (`@measured/puck` to
  `@puckeditor/core`). Pin the exact version, and keep our model independent
  of Puck's internals so the editor can be swapped without touching
  published sites.
- **It brings React and about forty dependencies** (drag and drop, rich
  text, popovers) into a page that holds a publishing key. §5.1 answers this
  by keeping the editor away from the key.
- **No free-form layout.** That is the design, but it is a limit: a user who
  wants a button eleven pixels to the left has to use the upload path.

If the answer is "I want Framer-like free-form editing", the engine becomes
GrapesJS and the work shifts: a custom interface over its APIs (the stock one
is not for non-coders and has no phone layout), storing its project file,
bundling its icons, and turning its telemetry off. §5.2 to §5.5 do not change.

## 5. Architecture

### 5.1 Editor

- **Where**: a lazily loaded part of `packages/builder`, replacing the "Write
  a page" tab. Sign-in, name choice, cost, publish and "Upload a site" stay as
  they are.
- **Away from the key**: proposed as a sandboxed frame with no access to the
  page around it. **Not built in milestone 1**, which took the fallback: the
  editor runs in the builder's own page, so that text is edited in place and
  images share one store with the rest of the builder. What limits the risk
  today: Puck and React are pinned to exact versions and bundled at build
  time, nothing is fetched from another host, the editor's code loads only
  when the editor is opened, and on `dash.site/new` the key is dropped after
  each publish and after ten idle minutes. The sandboxed frame is still the
  aim (§6, §7).
- **Blocks for milestone 1**: profile header (picture, name, tagline), text
  (headings, bold, links, lists), link list, image, columns of cards, button,
  divider, footer.
- **Looks**: a set of colours and a type stack applied to every block. A new
  page starts on **Auto**, which is light for a visitor whose system is light
  and dark for one whose system is dark. Paper, Night and Signal are looks an
  author picks on purpose, and they stay as picked for every visitor.
- **Light and dark**: everything on dash.site follows the system setting. The
  builder and the editor do (Puck's colours are mapped onto the builder's
  own), and so does a page unless its author picked a look.
- **Page model**: version 1 was `{ v, theme, pages: { "/": [ { type, props } … ] } }`;
  version 2 ([§10](#10-what-the-builder-makes-now)) holds several pages, posts
  and the site's own settings. Drafts are saved in the browser. On publish the model is stored once as
  `/dash-site.json`, so the owner can reopen and edit the site from any
  device. On the reference page that file is 693 bytes compressed, about
  0.0002 DASH.
- **Rendering**: HTML with one inline stylesheet holding only the rules of
  the blocks used. No script unless a widget is on the page. Text entered by
  the user is escaped; rich text is cut down to a short list of tags.
- **Images**: the largest cost by far, so they are resized and re-encoded to
  WebP in the browser before they enter the page, with the stored size and
  its price shown per image. An owner with many or large images can keep
  them off Platform instead, from a panel in the same step
  ([BULK-STORAGE.md](BULK-STORAGE.md)). Reopening a site fetches such images
  from their places. It keeps them there only when the person reopening is
  signed in as the site's owner: anyone can publish a page that lists places
  of their choosing, so another site's places are never taken on trust.
- **Fonts**: system font stacks. Web fonts are deferred (§5.4).
- **Cost meter**: the existing estimate, always visible while editing, split
  into text and images.
- **Existing drafts** of the current form convert to a header, a text block
  and a link list.

### 5.1.1 Versions

Everything a builder-made site stores says which version of its format it
is, so that a later builder can change the format without guessing.

| What | Where its version is | Rule |
| --- | --- | --- |
| Page model | `v` in `/dash-site.json` (3 today, written as 2 when the site uses nothing of 3) | Any change to the model's shape raises `v`. A builder opens every version up to its own and saves the lowest that holds the site. A page from a newer builder is refused with a message to reload, never half-read. A draft from a newer builder is left in the browser as it is, and nothing is saved over it |
| Draft images and remembered places | None: `dash-sites.page-images` and `dash-sites.outside` in the browser | Both are caches of what the page and the published site already say. An entry a builder cannot read is skipped, and nothing is lost that publishing or reopening does not bring back |
| What each site holds, as the builder last read or wrote it | `v` in `dash-sites.page-published` in the browser (1) | Saved with every save of the draft, so that a reload finds the draft with the baselines of the tab that saved it. A publish applies only what the owner changed since the baseline. A value a builder cannot read counts as nothing known, and the builder reads the site again |
| Published HTML | None of its own | It is an output of the model. Republishing from a newer builder rewrites it; until then it stays exactly as published |
| Manifest | `v` (1; 2 with brotli or npm files; 3 when a file is kept outside Platform) | A writer uses the lowest version that holds the site. Version 3 readers ignore what they do not know ([BULK-STORAGE.md](BULK-STORAGE.md)). Only a change older readers must not ignore raises it |
| Widgets (§5.2; written today, §10) | A `v` attribute on each tag | A site keeps the widget scripts it was published with. A script leaves alone a tag whose version it does not know |
| Records on Platform | The data contract | Read through `@dash-sites/core`'s resolver only, so the builder follows a contract change without changes of its own |

### 5.2 Widgets

The rule: the shell gains nothing for widgets. Every byte of widget code is
either a file in a site's proved manifest, or an npm file whose hash is in
that manifest.

A widget has two parts, because showing comments and writing them need
different things.

**Showing** is a script stored in the site:

```html
<dash-comments v="1" thread="/"></dash-comments>
<script src="/dash-widgets.js" async></script>
```

- `dash-widgets.js` is a file of the site like any other. The builder adds
  it when a page has a widget; an uploaded site includes the same file.
- It reads comments and tallies from Dash Platform with proofs and shows
  them as plain text. It starts when the widget scrolls into view.
- It follows the visitor's light or dark setting, unless the site's author
  set a theme, which it then uses. The sign-in and confirm dialog follows
  them too.
- This works on today's shell. Its worker leaves requests to other hosts
  alone, and the showcase site at `p2p.dash` already does proved reads from
  inside its page.
- A site keeps the version it was published with until its owner republishes.

**Writing** (signing in, posting, voting, moderating) happens in the page
too, since 2026-12-03 ([SOCIAL.md](SOCIAL.md) §9.3):

- The site asks the visitor's wallet for a key of its own, bound to the
  social contract, with a small limit and a short life (proposed 0.01 DASH
  and 30 days), and keeps it in its own storage. Each site is its own origin
  under the shell, so no other site can read it.
- A dialog over the page shows the code, then whose wallet answered, then,
  for each write, what will be written and what it costs, and refuses before
  paying what cannot succeed. Nothing the project runs sits between a
  visitor and Platform.
- The price, accepted by Pasta: a dishonest site can use its signed-in
  visitors' keys on other sites until they run out (SOCIAL.md §9.4).
- A page in a frame signs nothing.

The first design put writing in a separate Dash Site of ours, opened in a
tab, which held one key for every site. It was built and run on testnet
(`widgets-test-2612.dash`) and dropped: it made one name of the project sit
between every visitor and Platform.

### 5.3 Contract

Built, registered **read-only** and rehearsed on testnet (2026-12-03):
[SOCIAL.md](SOCIAL.md) has the schema, which rule Platform enforces and which
readers do, the measured costs and the rehearsal. Not on mainnet.

One contract, `dash-sites-social`, registered by the identity that owns the
`dash-sites` contract (the wallet rule in §5.5 needs that), separate so that a
key for commenting can never publish or replace a site, and read-only so
that nobody, the project included, can change what every site's comments
depend on.

| Type | Written by | What Dash Platform enforces |
| --- | --- | --- |
| `comment` | any identity with a DPNS name | The site record exists. The commenter owns the name. A reply is in its parent's thread. Under the site's "invited" setting, only from the owner and those listed. Never edited; its author can delete it |
| `settings` | the site's owner | One per site: open, approve before showing, or invited commenters only |
| `member` | the site's owner | An identity listed as moderator or commenter, once per site |
| `decision` | the site's owner or a current moderator | Hide or show one comment, or hide an author; one per writer and target. Read by target, whoever wrote it |
| `poll` | the site's owner | One per slug per site; never edited or deleted |
| `vote` | any identity with a DPNS name | The poll exists and is open, the option exists, one vote per identity. The tally counts each version apart |

Readers count only the decisions of the owner and of the moderators listed
now, made in their current term, and show a comment under "approve" once one
of them approved it. What a site shows is not who can read: every comment is
public on Dash Platform as soon as it is written.

### 5.4 The SDK, by hash from npm

Widgets run the SDK in the page: to check proofs, and to sign. The shell's
worker has its own copy, but a page cannot use it. There were three ways to
give a page the SDK:

| | Committed on Platform | Cost | Shell |
| --- | --- | --- | --- |
| **List the npm file's addresses and its hash in the site's manifest**; the browser fetches it from an npm mirror and the shell checks it | The hash is. The bytes come from jsDelivr, then unpkg | Nothing stored | One addition: a manifest entry may say where a file is kept |
| Store the SDK in each site | Fully | About 1.7 DASH per site | Unchanged |
| Load it from jsDelivr by address, as the showcase site does today | No: the mirror decides what runs | Nothing | Unchanged |

The first is now built, as the general mechanism for keeping any large file
outside Platform ([BULK-STORAGE.md](BULK-STORAGE.md)): a file's entry lists
places, and the shell serves only bytes that match the proved hash. It says
nothing about widgets. For the SDK the places are two HTTPS addresses.

Measured on testnet, through the shell in Chromium: a site listing
`@dashevo/wasm-sdk@5.0.3/dist/raw/wasm_sdk_bg.wasm` (26.7 MB) at jsDelivr and
unpkg stores nothing for it on Platform, and the file is fetched and checked
in under 2 seconds. It does not count against the 50 MB a site may store.

Still true for widgets:

- Visitors' browsers contact jsDelivr or unpkg, which a site with every file
  on Platform never does. With widgets that becomes normal for any site that
  has one.
- A page with a widget runs a second copy of the SDK beside the worker's.
  The shell keeps the checked file for each site, so a returning visitor
  does not fetch it again.

Fonts are npm packages too, so the same mechanism could give builder-made
sites web fonts at no storage cost. That is a separate product call; fonts
stay on system stacks until it is made.

### 5.5 Identity

- **Building and publishing**: unchanged. A wallet sign-in gives the builder
  a key that can only write `dash-sites` documents.
- **Commenting and voting**: each site shows the same wallet sign-in (QR
  code, or a link on a phone), asking for one key that can only write
  `dash-sites-social` documents, on any site, labelled "Comments and votes,
  kept by alice.dash" with the site's name, with a proposed limit of 0.01
  DASH and 30 days. The wallet's owner sees and can
  change both. The page then shows "answered as alice.dash, keep it?". It
  has no paste-a-private-key option.
- **One approval per site**: the key is kept in that site's storage until it
  expires or the visitor signs out there. It is not limited to that site: it
  can comment and vote on any Dash Site, which the sign-in dialog says.
- **The owner's side** (opening a poll, setting who may comment) needs a
  `dash-sites-social` key as well. App Connect lets one request carry several
  keys, provided the contracts share an owner, so the builder asks for both
  in a single approval when a site has a poll or comment settings. Hiding and
  approving happen on the site itself, with the owner's or moderator's key
  for that site.
- **Usernames** are not looked up when comments are shown: each comment
  carries its author's name, and Platform refused it unless the author owned
  that name when writing.

### 5.6 Costs

| What | Who pays | About |
| --- | --- | --- |
| A one-page site of text | owner, once | 0.0026 DASH estimated; one published on testnet for 0.0022 |
| Its page model, for later editing | owner, once | under 0.0002 DASH |
| A 60 KB photo | owner, once | 0.020 DASH |
| A 200 KB photo | owner, once | 0.064 DASH |
| Widgets on a site | owner, once per site | measured on testnet: the Community template with a Comments block published for 0.0198 to 0.0254 DASH, with its poll and who may comment, most of it the four widget scripts (179 KB, 60 KB with brotli; 68 KB and 25 KB before signing moved into the site); the SDK is named by hash and stores nothing. Republishing with a change cost 0.0032 to 0.0065 |
| A comment or a vote | the commenter or voter | measured: a comment 0.0006 to 0.0009 DASH, a vote 0.0004 to 0.00056 ([SOCIAL.md](SOCIAL.md) §4) |
| Moderation | the owner or a moderator | measured: about 0.00025 to 0.00046 DASH for a first decision on a target, 0.00003 to 0.00004 to change it; settings 0.00045, a member 0.0005 and a new role 0.0003 at publish |
| Registering the social contract | Pasta, once per network | 0.345978 DASH on testnet, read-only |
| Opening a poll | owner, once per poll | about 0.00024 to 0.00031 DASH, at publish; the meter says about what each costs from its question and options |
| The SDK | nobody | named by hash, fetched from npm mirrors |
| The editor | nobody | static files of the builder, not on Platform |

A photo costs roughly ten to thirty times what the rest of a page does, which
is why the image step and the meter are in milestone 1. That a comment costs
its author something, however little, is also the first line of spam control.

## 6. Risks

| Risk | What limits it |
| --- | --- |
| Puck changes or stalls before 1.0 | Exact version pinned; our model and renderer do not depend on it; the fallback is our own section list |
| A compromised editor dependency steals a publishing key | Open after milestone 1: the editor shares the builder's page (§5.1). Exact versions are pinned and bundled at build time, the code loads only when the editor is opened, and `dash.site/new` drops the key after each publish. The builder's policy must allow connections to any HTTPS host, because Platform nodes are bare addresses, so a sandboxed frame is the real control and is still to be built |
| A site uses its visitors' keys on other sites | Accepted (Pasta, 2026-12-03): each key is limited to the social contract, 0.01 DASH and 30 days as proposed, and the wallet lists it under the site's name. [SOCIAL.md](SOCIAL.md) §9.4 |
| Comment text attacks the page showing it | Text is rendered as text, never as HTML, and the script that shows it holds no key |
| An npm mirror is down or serves other bytes | Two mirrors, and nothing runs unless its hash matches. The widget is then missing; the rest of the site is not affected |
| Published sites keep an old copy of the script | Each tag is versioned and each site carries the scripts it was published with. Documents a script does not know are skipped or refused, never misread (SOCIAL.md §1.3) |
| Spam and abuse in comments | Each comment costs its author and needs a name; owners and their moderators hide, mute, approve before showing, or take comments from invited people only. Nothing can be forced off Platform, and a comment is public for as long as its author leaves it |
| Polls are not sybil-proof | One vote per identity with a name, and both cost little. Polls measure sentiment; say so in the widget. A later rule could admit only names older than the poll |
| The contract's terms are permanent, and it is read-only | Rehearse on testnet first, with every refused write, as PR #14 did; rehearse on protocol 14 before mainnet. Mainnet registration is a separate decision |
| Wallets and a key per site | The flow is the one the builder uses today. How DashPay presents "Comments and votes, kept by alice.dash" keys, one per site, and the builder's two-key request, needs a test on both wallets |
| Depends on PR #14 and its mainnet contract | Milestone 1 does not. Comments wait for the new contract on each network |
| People expect free-form design | The upload path stays, and widgets work in uploaded sites |

## 7. Phases

Each milestone ends on testnet and is usable on its own.

| | What ships | Done when |
| --- | --- | --- |
| **M1: Blocks** | Puck in the testnet builder with the eight blocks and three themes of §5.1, the image step, the cost meter, drafts, and reopening a published site for editing. No widgets, no contract, nothing on mainnet | The reference page is built and published on a phone and on a desktop, costs at most 0.002 DASH, and reopens for editing on another device. The builder's policy is unchanged and it makes no request to another host. The existing end-to-end tests pass |
| **M2: Comments** | The social contract on testnet (rehearsed). The scripts that show comments and sign in the page: signing in, posting, deleting, and moderation by the owner and the moderators the site lists. A Comments block | A comment posted from DashPay on one testnet site appears there, cannot be posted under a name the author does not own, and can be hidden by the owner. The shell has no widget code in it. Measured costs per comment and per site are in the docs |
| **M3: Polls** | Opening a poll from the builder, voting, proved tallies, closing. A Poll block | A second vote from the same identity is refused by Platform, and a vote after closing is refused |
| **M4: Mainnet** | The builder at `dash.site/new`, the social contract on mainnet | After PR #14's contract is on mainnet and Pasta approves the registration, with its cost quoted from testnet |
| **Sites** (built, §10) | Several pages, a blog list that pages itself, a template gallery, 19 more blocks, pictures and video at an address, embeds, a payment block, live network numbers, fetching a site from an address | On `dash.site/new`; needs no contract |
| Later | Web fonts, more widgets (guestbook, reactions), a Publii guide, posting inside the page | |

**M1 as built.** The reference page was built in the editor and published on
testnet (`page-demo-2511.dash`), then opened for editing in a second browser
that was not signed in. The builder's policy is unchanged, and the editor
makes no request to another host. Three things fall short of the row above:

- The reference page's text is estimated at 0.00259 DASH, and at 0.00262
  DASH with its 96-pixel picture, over the 0.002 target. Under the contract
  of PR #14 any site starts at about 0.0021 DASH: 0.0011 for its record and
  0.0005 for each of its first two chunks, before their bytes. The estimate
  is an upper bound, and a text page published on testnet for 0.00219 DASH.
- Phones were tested in Chromium's emulation with touch, not on a device,
  and Safari and Firefox were not tested.
- The editor is not in a sandboxed frame (§5.1).

Added since the row was written: the Auto look, and the panel that moves
large files off Platform.

**M2 and M3 as built** (testnet, 2026-12-03, reworked after a review on 2026-12-04), on version 2 of the design.
The Comments, Poll and Sign in with Dash blocks and the scripts that show
them and sign in the page, as [SOCIAL.md](SOCIAL.md) §9 describes them.
`e2e/social-widgets.mjs` runs the whole of it on testnet through a local copy
of the shell, with three identities. The owner builds a site from the
Community template with a Comments block, sets "Anyone, once approved" and
lists a moderator in the Design panel, signs in with the scripted wallet,
which grants two keys in one approval, and publishes, which opens the poll
and writes the settings before the name points at the new version: a watcher
reads the settings at the block where the name first points at it and finds
"approve" already there. A visitor signs in on the site (one key, "Comments
and votes, kept by comments-demo-2612.dash", kept in the site's storage) and
comments; the confirmation says the comment is public on Dash Platform at
once, and the site shows it only to its author and the moderator, marked as
waiting, until the moderator approves it on the page; a fresh browser then
sees it. The visitor replies, deletes the reply and votes; a second vote from
a stale tab is refused before paying. The moderator comments; a visitor
reading one comment a page opens the site, the moderator hides the approved
comment, and the visitor's "Show more" does not show it. A fresh visitor no
longer sees it either. Another browser opens the site for editing and
reads who may comment back from Platform; the owner switches to "Only people
you invite" and publishes again, and the watcher finds "invited" in force
when the name points at that version; a visitor who is not signed in, and the
visitor who is signed in but not invited, are told they cannot comment
before they sign anything. Signing out deletes the key. The demo stays
published as `comments-demo-2612.dash`. What falls short of the rows above:

- No real wallet was used: the scripted wallet (`e2e/wallet-responder.mjs`)
  answered every sign-in. DashPay's handling of a key per site, labelled
  "Comments and votes, kept by alice.dash", and of a two-key request, is
  untested.
- Platform's own refusals (a name the author does not own, a second vote, a
  vote after closing, a stranger's moderation, a comment under invited from
  someone not listed) were proved by the rehearsal of the contract
  (SOCIAL.md §5). Through the widgets, the page refuses those before paying,
  so Platform is not asked.
- The shell has no widget code in it, and `packages/shell` was not changed.

M1 is deliberately the part with no permanent consequences: no contract, no
visitor keys, no new name, no change to the shell. It answers whether people can build a site
they like without writing code.

## 8. Decisions wanted

1. ~~Blocks (Puck) or free-form (GrapesJS)?~~ Decided and built: blocks,
   with upload as the free-form path.
2. ~~Go for M1 on the testnet builder?~~ Decided and built (§7).
3. ~~Should the social contract have moderators?~~ Decided (Pasta,
   2026-12-03): no contract-level moderators; each site's owner sets its own
   moderation and may list moderators, and the contract is read-only.
4. ~~Add a manifest version to the shell~~ Decided and built: in manifest
   version 3 an entry may list where a file is kept (§5.4).
5. ~~The widget name~~ Decided (Pasta, 2026-12-03): there is no write site,
   so no widget name.
6. **May builder-made sites load fonts from npm mirrors** as well?
   Recommended: not yet.
7. **Move the editor into a sandboxed frame before the builder with the
   editor goes to `dash.site/new`?** Recommended: yes (§5.1).
8. **The builder's policy now lets it show pictures and play media from any
   https address** (`img-src https:`, `media-src https:`), so that a picture
   or a video kept elsewhere is seen while editing. Frames from other sites
   are still not loaded in the builder: an embed shows as a note there and as
   a frame only on the published site. The cost: opening a published site for
   editing loads the pictures it names, which tells their hosts the editor's
   address. Scripts, styles, fonts and frames are as strict as before.

## 9. Not in this proposal

Free-form layout in our own editor, a server of any kind, comments on
websites that are not Dash Sites, private or paid content, token-gated
pages, weighting votes by masternode or balance, and anything on mainnet
before M4.

## 10. What the builder makes now

Built on 2026-12-02, on top of milestone 1. Nothing here needs a contract, a
name of ours or a change to the shell.

**The model is version 3** when it uses comments, polls, signing in or who may
comment, and version 2 otherwise (VERSIONING.md). `/dash-site.json` holds:

```json
{ "v": 2, "theme": "paper",
  "site": { "title": "…", "logo": "…", "nav": "auto", "links": [], "footer": "…", "accent": "#0b5cad", "font": "serif" },
  "pages": [ { "path": "/", "title": "…", "description": "…", "menu": "show", "blocks": [ { "type": "hero", "props": {} } ] } ],
  "posts": [ { "slug": "…", "title": "…", "date": "2026-12-02", "summary": "…", "cover": "…", "tags": "a, b", "author": "…", "blocks": [] } ] }
```

- Empty fields and defaults are left out, so the same site always gives the
  same bytes. A version 1 model opens as a site of one page.
- The first page is the home page. A page's address is up to three short
  lowercase segments. `/images`, `/page`, `/blog/…` and `…/page/N` are kept
  for the site itself. Posts live at `/blog/<slug>/`.
- Limits: 40 pages, 200 posts, 100 blocks in each.

**What is published.** A page for every address (`/about/index.html`), a
post for every post, and `…/page/N/index.html` for the further pages of a
post list. A site of one page carries its styles inside the page, as before;
a larger one shares `/style-<hash>.css`. Each stylesheet holds only the rules
its pages use. Layout responds to the width of the page with container
queries, so the editor's canvas and the published page share one stylesheet.
The site's menu, its footer, a post's heading and the links between posts are
drawn on every page that has them. There is still no script, except on a page
with a live Dash block.

**Blocks** (30): profile, hero, heading, text, links (list, buttons or a
row), image, gallery, picture and text, cards, numbers, quote, questions,
price list, timeline, button, video, embed, blog posts, page menu, previous
and next, note, code, divider, space, small print, Pay with Dash, Dash
network numbers, and, on a network with the social contract (testnet today),
Comments, Poll and Sign in with Dash.

- **A picture** is one the site stores (resized to WebP, priced as before) or
  one at an `https://` or `ipfs://` address, which costs nothing to store and
  shows for as long as that address serves it. An `ipfs://` address is shown
  through one public gateway (`ipfs.filebase.io` today: `ipfs.io` and
  `dweb.link` stopped serving files to pages in 2026). A page without scripts
  can name only one gateway. A picture that must not depend on one belongs in
  the files kept outside Platform, which the shell checks by hash.
- **Video** takes the address of a file (`<video>` or `<audio>`), an
  `ipfs://` address, or a YouTube, Vimeo, Odysee or Spotify page, which
  becomes that service's player in a frame (YouTube without cookies).
- **Embed** frames any https address, or the address inside embed code pasted
  into it, in a sandbox that cannot move the page around it.
- **Blog posts** lists posts newest first: the latest few, or all of them a
  page at a time with links to the pages. **Previous and next** links a page
  to its neighbours in the menu, or a post to the posts around it.
- **Pay with Dash** makes a `dash:` payment request from an address (its
  checksum is checked), an amount and a label, with the QR code drawn into
  the page as SVG. It has no script and reads nothing.
- **Dash network numbers** shows the latest Platform block, the latest
  chain-locked Core block, the epoch and the age of the last block. The page
  publishes the labels and `<dash-chain v="1" net="mainnet">`; `/dash-widgets.js`
  (5.5 KB, stored in the site only when a page has the block) asks three
  Platform nodes for their status and shows the furthest along, then again
  every 20 seconds while the page is in view. It is the showing half of §5.2
  for a widget that needs no contract: it holds no key and writes nothing.
  These numbers are not proved. The script carries the node list of the day
  the site was published; publishing again refreshes it.
- **Comments** shows a page's thread, newest or oldest first, a few at a time
  with "Show more", replies under the comment they answer, the count and
  relative dates, and a box to write in. Options: heading, order, how many at
  a time, and a thread name shared by several pages (advanced). Visitors sign
  in and write in the page, under their Dash name, after a dialog shows what
  will be written and what it costs; they can delete their own comments. The
  site's owner and its moderators, signed in on the page, see waiting and
  hidden comments marked and can approve, hide, mute an author, and show
  either again.
- **Who may comment** is a site setting, in the editor's Design panel on a
  network with the contract: anyone with a Dash name (comments show at once),
  anyone once approved, or only people the owner invites; plus moderators and
  invited commenters, by Dash name. Approving, hiding and muting decide only
  what the site shows: a comment is public on Dash Platform as soon as it is
  written, and the panel says so. Publishing checks that each name is
  registered before anything is paid, stores the files, then writes the
  settings and members with the owner's social key and reads them back, and
  only then points the name at the new version; a sign-in without that key,
  or a write that does not show, stops the publish there. Opening a site for
  editing reads them back from Platform, with each member's identity, and a
  publish applies only the owner's edits since, each on its own: an edit
  already on Platform (a publish that stopped half way) is not written
  again; a name that now belongs to another identity, or a record the owner
  edited that was changed from another browser since, stops it with the
  reason; changes from another browser to what the owner did not edit are
  kept, and after the publish the editor shows them, so that a later publish
  does not undo them. Writes name what they read: the settings record at its
  revision, a member's record to delete before a new role is written. Whose
  each listed name was is kept beside the draft, so a reload does not forget
  it and a name that changed hands is not listed for its new owner. One
  identity under two names is listed once, as moderator if either says so;
  members the editor does not show (no name, a role a newer builder wrote, or
  past its 16 moderators and 100 invited) stay listed. A template or a fresh
  start keeps who may comment, which is a setting of the site. What the site
  at the chosen name holds is read when the name is chosen, and the meter and
  the line beside Publish say about what the polls and records it would
  write cost, counting every name as new until it is read.
- **Poll** asks a question with 2 to 8 options and an optional last day to
  vote, and shows the proved tally with bars, how long it stays open, and the
  visitor's own vote. A poll on Platform never changes, so its slug comes
  from its question, options and closing time: editing any of them makes a
  new poll, which the editor says beside the fields. Publishing opens the
  polls the site does not have yet, before the name points at the new
  version; the meter counts about what each costs from its question and
  options ([SOCIAL.md](SOCIAL.md) §4). That needs a key for `dash-sites-social`, so when the site has a poll
  the wallet sign-in asks for both keys in one approval. A sign-in that
  cannot write polls (a wallet that granted only the publishing key) gets the
  site published and a sentence saying how to open the poll.
- **Sign in with Dash** is a button; once signed in it shows the name and
  "Sign out", shared by every widget on the page, and the page's own script
  hears `dash:signin` and `dash:signout`.
- These three read with proofs from inside the page, with the SDK the site
  names by hash, and sign every write in the page with the visitor's key for
  that site ([SOCIAL.md](SOCIAL.md) §9 has the files, sizes and threat
  model). In the editor and the preview they show invented comments and
  votes. A builder for a network without the contract (mainnet today) does
  not offer them; a model that holds them still opens, shows a note in their
  place and publishes without them.

**Looks.** Nine: Auto, Dash and Ink follow the visitor's light or dark
setting; Paper, Night, Forest, Signal, Terminal and Blossom stay as picked. A
test holds every look to 7:1 for text, and 4.5:1 for soft text, links and
text on buttons. A site may set its own accent colour and one of five type
stacks. Fonts are still system stacks.

**Templates.** Twelve, each a complete site with real sentences in it (on
testnet the Journal's posts carry Comments, and the Community home page a
Sign-in button and a Poll):
Profile, Journal (a blog), Launch, Portfolio, Small shop, Community,
Handbook, Event, Cafe, Channel, Resume and Coming soon. The gallery draws
each from its model, and a template can be opened full size, with its pages
working, before it is chosen. A template with no picture stores none, so the
cheapest costs what a page of text costs.

**The editor** edits every page and post. Pages are added, reordered and
removed from one menu; the first post adds a Blog page to list it. Screen
sizes narrow the canvas to a tablet and a phone. The preview shows the whole
site in one document that needs no scripts: every page is a section, and a
link to a page shows that section.

**Fetching a site from an address** fills the upload tab from a GitHub
repository (any branch and folder; the folder with the `index.html` is found
among `docs`, `dist`, `build`, `public`, `_site` and `out`), a link to a
`.zip` or a `.tar`, an IPFS address, or a live website that lets other pages
read it (GitHub Pages does; most hosts do not, and the builder says so in
plain words). Fetching again and publishing replaces the site: only what
changed is paid for. There is no proxy: the browser fetches, so a host that
refuses other pages cannot be copied from here.

What is not built: comments, polls and signing in on mainnet (milestone 4),
a sandboxed frame for the editor (§5.1), web fonts, and a feed for blogs.
