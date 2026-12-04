# Comments and polls: the `dash-sites-social` contract

Status, 2026-12-04: version 2 of the design, registered **read-only** and
rehearsed on **testnet only**. Testnet contract:
`FqC3fwcXH3qCJ7NNCUDGLUMfcMjdzUeGAwsCwTTLZVwB`, owned by
`AkhihKhRLGjKB1WTdUG7BWrGnTaTTHcMzdSBsKSJ5GNm`, the owner of the testnet
`dash-sites` contract. Nobody can update it, its owner included: an update
was tried and refused (§5.3). Two earlier read-only registrations are
superseded and unused: `7aNt3ZsiBX6Ac9KjoXDt4LrqtAUreYrGXxz2spgYbF3Y`, whose
tally could not be fixed by readers (§1.5), and
`5UjzXEJ5sAUesdwPKYi2u7zasGvh8JD6sJ74PxCUB23v`, which dated a moderator's
term by a timestamp the owner could move (§1.6). Neither left testnet, and
nothing reads them. Nothing is on mainnet, and mainnet builds offer none of
the blocks; [§8](#8-before-mainnet) lists what has to be decided first.

The widgets on top of it ([§9](#9-the-widgets)) are the Comments, Poll and
Sign in with Dash blocks of the builder. Nothing the project runs sits
between a visitor and Platform: each published site asks the visitor's
wallet for a key of its own, keeps it in that site's storage and signs in
the page.

What it is made of:

- the schema template, [`contract/dash-sites-social.v2.json`](../contract/dash-sites-social.v2.json),
  pinned by `packages/core/test/social-contract.test.ts`;
- the client, `@dash-sites/core/social` (`packages/core/src/social.ts`);
- the rehearsal, `scripts/social-rehearsal.mjs`, which writes every rule on
  testnet, accepted and refused, and prints what each write cost;
- the widgets, `packages/builder/src/widgets/`, and the builder's settings.

**Version 1 of the design** (one site owner hides, writes go through a
separate "write site" in a tab, an updatable contract) was registered on
testnet as `DR13HPdR18mUjgy4JsMsCuYEZXkvrtcoNd5PVUhzp8Bo` and never left
testnet or an unmerged branch. Nothing reads it any more; its write site
`widgets-test-2612.dash` stays published on testnet and is not used.

## 1. The contract

Six document types in one contract, separate from `dash-sites` so that a key
for commenting can never publish or replace a site. It is registered by the
identity that owns the network's `dash-sites` contract, because App Connect
grants keys for several contracts in one approval only when they share an
owner, and the builder asks for both in one. It declares no contract-level
moderation, no tokens, no groups and no fees.

**It is read-only.** It is registered with `config.readonly: true`, so
Platform refuses every update of it, from anyone, forever
(`DataContractIsReadonlyError`, 40001). No one, the project included,
controls what every site's comments depend on. The price: nothing in it can
be fixed or raised later. A change means a new contract, which readers would
read next to this one.

The schema is a template: its `site` references name the `dash-sites`
contract, whose id differs per network, so the file holds the placeholder
`DASH_SITES_CONTRACT_ID`, which `fillSocialSchema(template, id)` fills.

```
comment   immutable, deletable by its author
  site                       $id of a dash-sites site record; it must exist
  thread                     1-63 printable ASCII: a page path or a key the page chose
  normalizedParentDomainName "dash"
  normalizedLabel            the author's DPNS name; the author must own it
  label                      that name as DPNS spells it, e.g. Alice
  text                       1-2000 characters, at most 5120 bytes of UTF-8
  replyTo                    optional: a comment on the same site and thread
  v                          1-255
  index thread (site, thread, $createdAt), rangeCountable
  index site   (site, $createdAt)
  index author ($ownerId, $createdAt)

settings  mutable, deletable, one per site, written by the site's owner
  site     $id of a site record the writer wrote
  mode     0 open, 1 approve, 2 invited (0-255)
  v        1-255
  unique index site (site)
  index mode (site, mode), countable

member    immutable, deletable, written by the site's owner: a new role is a new record,
          so each record's $id is one appointment
  site     $id of a site record the writer wrote
  identity an identity that exists
  role     1 moderator, 2 commenter (1-255); 1 and 2 mean this in every version
  v        1-255
  unique index identity (site, identity)
  index role (site, identity, role), countable

decision  mutable, deletable, written by the site's owner or a moderator
  site     $id of a site record: the writer wrote it, or is listed on it as moderator
  comment  a comment on this site     } exactly one
  author   an identity id             } of the two
  state    1 hide, 2 show (1-255); 1 and 2 mean this in every version
  v        1-255
  member   optional: $id of the writer's own member record on this site, role moderator
  unique index comment (site, comment, $ownerId), skipIfAbsent
  unique index author  (site, author, $ownerId), skipIfAbsent

poll      immutable, never deleted, written by the site's owner
  site, slug (1-63 of a-z 0-9 -), question (1-300), options (2-8 distinct, 1-100 each),
  closesAt (optional block time in ms), v 1-255
  unique index slug (site, slug)

vote      immutable, never deleted
  poll, choice (0-7), the voter's name as for a comment, v 1-255
  unique index voter (poll, $ownerId)
  index tally (poll, v, choice), countable
```

What each mode means is in [§1.2](#12-what-readers-show).

### 1.1 The rules, and who enforces each

Platform enforces what its rule language can say robustly; readers enforce
the rest, and only ever read documents of writers they trust.

| Rule | Enforced by | How | Refused with |
| --- | --- | --- | --- |
| A comment, settings, member, decision or poll is on a site record that exists | Platform | `site` refers to the `dash-sites` `site` type as a `permanentDocument`; site records are never deleted | 40120 |
| A comment or vote carries a name its writer owns at write time, spelled as DPNS has it | Platform | `normalizedLabel` refers to the DPNS `domain` by `(parent, label)` `where $ownerId == $ownerId`; rule `labelOfName` | 40127, 10422 |
| A reply answers a comment of the same site and thread | Platform | `replyTo` refers to a `comment` `where site, thread` agree | 40120, 40127 |
| Only a site's owner writes its settings, its members and its polls | Platform | `site` refers to the site record `where $ownerId == $ownerId` | 40127 |
| One settings record per site; one member record per identity per site; one poll per slug | Platform | unique indexes | 40105 |
| A member is an identity that exists, and a member record never changes: a new role is a delete and a new record | Platform | `identity` refers to an `identity`; `member` has `documentsMutable: false` | 40120, 10404 |
| **Only the owner or a current moderator writes a decision**, and a moderator taken off the list can no longer change one | Platform | `decision.site` refers, `anyOf`, to the site record `where $ownerId == $ownerId`, or to the `member` found by `(site, writer)` `where role == 1`. A `deletableDocument` found by `findBy` is checked again on every replace | 40120 (a stranger), 40127 (a commenter) |
| **A decision names the appointment it was made under**: the writer's own member record, on the same site, as moderator | Platform | `decision.member` refers to a `member` by `$id` `where site == site, identity == $ownerId, role == 1`; a `deletableDocument` reference is checked again on every replace, so a decision of an earlier appointment can be changed only by naming the current one | 40127 (someone else's record, another site's, a commenter's), 40120 (a record that is gone) |
| A decision names one comment or one author; the comment is on that site | Platform | rule `commentOrAuthor`; `comment` refers to a `comment` `where site` agrees | 10422, 40127, 40120 |
| One decision per writer per comment, and per author | Platform | unique indexes, `skipIfAbsent` so a decision on an author stays out of the comment index and the other way round | 40105 |
| **Under invited, comments only from the owner and those listed** | Platform | rule `invitedOnly`: if the site's settings say mode 2 (`countOf` settings by `(site, mode)`), the writer is the site record's owner (`referenced site.$ownerId`) or has a member record with role 1 or 2 (two `countOf` over `(site, identity, role)`) | 10422 |
| A vote is for a poll that exists and is open, names an option it has, once per identity | Platform | `poll` reference; rules `choiceOfPoll`, `pollOpen`; unique `(poll, $ownerId)` | 40120, 10422, 40105 |
| Comments, polls and votes are never edited; polls and votes never deleted | Platform | `documentsMutable: false`, `canBeDeleted: false` | 10404 |
| One vote per identity per poll, in whatever version | Platform | the unique `voter` index has no `v` | 40105 |
| Only a document's owner replaces or deletes it | Platform | always | 40102 |
| Sizes: text 5120 bytes; `v`, `mode`, `role`, `state` at most 255 | Platform | `maxBytes`; integer maxima, which also store them in one byte | 10417, 10101 |
| Which site record a name shows | Readers | the name's current owner's record, proved, as every page reads a site (DESIGN §4) | |
| **Which decisions count**: the owner's, and a moderator's only when it names the member record that makes them a moderator *now* | Readers | `SiteModeration` from the settings and members as Platform holds them, with each moderator's current record (`appointments`); `countedDecisions` drops a moderator's decision whose `member` is absent or another record. Decisions are read by target (`comment`, `author` indexes), whoever wrote them | |
| A vote counts only in the versions a reader reads | Readers, on Platform's index | the `tally` index counts each `v` apart; `tally` asks for each version it reads | |
| Which decision wins | Readers | the owner's on the comment, then the owner's on the author, then any moderator's hide, then any moderator's show (`judge`) | |
| What each mode shows, and to whom | Readers | [§1.2](#12-what-readers-show) (`commentsFor`) | |
| What an owner or moderator is offered and what a confirmation promises | Readers | the same rules that draw the thread, applied to the decisions as they would be after the write (`moderationEffect`, `usefulActions`): an action the owner's decision, or another moderator's hide or mute, would outrank is not offered, and is refused before paying | |
| A newer `v`, mode, role or state | Readers | [§1.3](#13-newer-formats) | |
| Text is text | Readers | text nodes only, each in an isolated run (`dir="auto"`, `unicode-bidi: isolate`) | |

Strangers cannot hide, approve, show again, unmute, change the mode or
otherwise change what a site shows: Platform takes none of those writes from
them, and readers would not count them if it did. A stranger can still write
comments and votes, which is what they are for.

**What a site shows is not who can read.** Every comment is public on Dash
Platform the moment it is written: anyone can read it with any client,
whatever a site shows. Approval, hiding and muting decide only what the
widgets of that site show; "invited" is the one setting that decides who can
write at all, because Platform enforces it.

Every code above was observed on testnet in the rehearsal (§5).

### 1.2 What readers show

The client's pure functions (`moderationOf`, `judge`, `commentsFor`) decide,
from proved reads only:

- **A comment's status.** The owner's decision on the comment decides, if
  there is one: hide hides it, show shows it. Else the owner's decision on
  its author: hide hides it (show overrules the moderators' mutes). Else any
  current moderator's hide, of the comment or its author, hides it. Else, under
  **open**, it shows. Under **approve** and **invited** it shows once any
  current moderator or the owner approved it (a decision with state show),
  or at once when its author is the owner or listed (moderator or
  commenter); otherwise it **waits**.
- **What the site shows to whom.** A comment that shows is shown to everyone.
  One that waits or is hidden is shown by the site only to its author, marked
  ("waiting for approval: this site does not show it to others yet",
  "hidden: this site does not show it to visitors"), and to the owner and the
  moderators, who see Approve, Hide, Show again, Mute and Unmute. It is public
  on Dash Platform either way, and the widgets say so.
- **Invited.** Platform refuses comments from anyone not listed while the
  mode is invited. A visitor who is not listed is told so before they sign
  anything (§9.3).

Consequences, written down because they follow from the rules:

- **A moderator taken off the list**: every decision they made stops
  counting at once. Comments they hid show again; comments they approved
  wait again, unless the owner or another moderator approved them too. This
  is the safe outcome when a moderator turned hostile. An owner who wants to
  keep a former moderator's decision makes it again. The documents stay on
  Platform until their writer deletes them, and nobody reads them.
- **A moderator appointed again** has a new member record, so they start with
  no decisions: one made under an earlier record counts only once they make
  it again, which rewrites it to name the new record (`decide`, about 0.00003
  DASH). Platform refuses a change to an old decision that does not name the
  new record.
- **A role changed** from moderator to commenter, or back, is a delete of the
  member record and a new one: the same effect on decisions as a removal and
  an appointment. The commenter's comments keep showing without approval.
  Nothing else rewrites a member record, so nothing else ends a moderator's
  term: the owner cannot, by rewriting a record, make a serving moderator's
  decisions stop counting.
- **The mode changed** from open to approve or invited: every comment whose
  author is not listed and that nobody approved goes back to waiting,
  including those shown under open. Back to open, they show again, unless
  hidden. What shows is always a function of the documents as they are now.
- **A name whose site record changes owner**: the new owner writes a new site
  record, so the name shows threads that start empty, open, with no members,
  decisions or polls. Everything of the previous owner stays with the
  previous record. A visitor's key for that site was kept in the browser
  under the name's address, and the shell deletes that storage when the
  name's owner changes, before it answers any file of the new owner's site
  (§9.4).
- **Counts** come from the thread index, which holds every comment, waiting,
  hidden and newer ones included. Until a widget has read the whole thread its
  header says so ("12 comments on Dash Platform"); once it has, it counts
  the comments it shows that viewer, so a moderator's count includes the
  waiting and hidden ones listed below it.

### 1.3 Newer formats

The contract takes any `v` from 1 to 255, and `additionalProperties` is
false forever, so a newer version can never add a property: it can only give
the same properties another meaning. Readers deal with each type by who
writes it and by what Platform's rules act on:

- A **comment**, which anyone with a name can write, in a newer version is
  left out and counted, so one cannot break a thread ("n comments need a
  newer version of this page"). The thread index has no `v`: a reader of
  several versions pages them in one time order, and the thread's count
  includes newer ones, which the header calls comments on Dash Platform.
- A **vote**, which anyone with a name can write, in a newer version is not
  counted: the `tally` index counts each `v` apart, and a reader asks for the
  versions it reads. Its voter has voted all the same (`hasVoted`), since the
  unique `voter` index holds one vote per identity in any version, so the
  widget offers them no vote and says why.
- **Settings** in a newer version, or with a mode the reader does not know,
  are refused as a whole: the site may mean something stricter. The widget
  says the site's comment settings need a newer version of the page. Mode 2
  means invited in every version, since Platform enforces it whatever `v`
  says.
- A **member** with role 1 or 2 is read in every version, since Platform
  grants a moderator's and a commenter's powers whatever `v` says; a reader
  that skipped it would show what that moderator hid. A role the reader
  does not know gives no powers, but the record is kept for writers: the
  identity's place on the list is taken, and the builder says a newer builder
  wrote it rather than trying to list the identity again.
- A **decision** with state 1 or 2 is read in every version, so a hide
  always hides. A state the reader does not know counts as not made, and its
  writer's next decision on that target replaces it rather than trying to
  write a second.
- A **poll** in a newer version is refused as a whole, as before.

### 1.4 Limits, chosen to last

Each limit is permanent, since the contract cannot change.

| Limit | Why it is the one to keep |
| --- | --- |
| `v`, `mode`, `role`, `state` 1 (or 0) to 255 | One byte each, with room for every version and value a reader could learn about; readers skip or refuse what they do not know |
| Comment text 2,000 characters and 5,120 bytes | 5,120 bytes is the most Platform stores in one string, so the byte cap costs nothing; 2,000 characters is a long comment, and a cost cap per comment for whoever reads a thread |
| Thread key 63 printable ASCII | The most an indexed string may hold; longer or non-ASCII keys are hashed (§9.2) |
| Poll question 300, options 2 to 8 of 100 characters | A poll reads on a phone; 8 options keep a tally to one proof with one count per option |
| Names: DPNS labels, `.dash` only | As DPNS has them |
| No `pattern` on free text | Control and bidirectional characters stay allowed, and readers isolate them; a pattern would refuse languages |
| No cap on members per site | Each member costs its site's owner; readers page through 100 at a time |
| No `closesAt` required | A poll may stay open; it cannot be edited later, so it cannot be closed later either |

### 1.5 Registered again: what changed, and why

The first read-only testnet registration,
`7aNt3ZsiBX6Ac9KjoXDt4LrqtAUreYrGXxz2spgYbF3Y`, could not be fixed by
readers: its tally index was `(poll, choice)`, so a vote in a newer version
was counted by every reader, while the reader skipped it when asking whether
that voter had voted. It never left testnet, so it was replaced, not
versioned, and nothing reads it. Before registering again every type was
gone through with one question: if readers later define `v` 2 of this type,
does every index and rule still give readers what they need, and can a
writer of a newer `v` confuse a reader of an older one?

| Type | What was found | What changed | What it costs every writer |
| --- | --- | --- | --- |
| vote | Counted in every version (the finding above) | `tally` is `(poll, v, choice)`; readers ask per version; `hasVoted` tells a newer vote from none | One more level in one index: see the vote rows of §4 |
| decision | Read per writer and per thread: a page of five comments read every decision of the owner and of each moderator on the whole thread and on every author of the site, again on each page | `thread` is gone; the unique indexes are keyed by target, `(site, comment, $ownerId)` and `(site, author, $ownerId)`, and a reader asks for the comments and authors it shows | Two rules fewer (`dependentRequired`, and `where thread` on `comment`), and a smaller document: see the decision rows of §4 |
| member, decision | A newer `v` was skipped, though Platform grants a moderator's powers whatever `v` says: a moderator listed in a newer version could hide comments that older pages showed | Role 1 and 2 and state 1 and 2 mean the same in every version, in the schema's descriptions; readers read them in any version | Nothing |
| comment | Newer ones sit in the thread index and its count | Nothing: they are left out and counted, and the header says what the count is (§1.2) | Nothing |
| settings, poll | Refused as a whole when newer, written only by the owner | Nothing | Nothing |

Two questions left open by the first lane were decided then:

- **Comments waiting for approval stay in the thread index.** A comment is
  immutable, so nothing in it can change when it is approved; an approval
  is a separate document. An index that left waiting comments out would need
  a field Platform sets from the member list at write time, which its rule
  language cannot write, or readers paging approvals instead of comments,
  which loses the thread's time order and doubles every reader's queries.
  So a stranger who pays for many waiting comments (about 0.0006 DASH each,
  with a name of their own) makes readers page past them. Readers page 100
  at a time, a mute hides them, and an owner who expects this chooses
  "invited", which Platform enforces.
- **A moderator appointed again does not bring back old decisions.** A
  decision names its writer, so the first registration counted everything a
  re-appointed moderator ever decided. The second registration compared a
  decision's `$updatedAt` with the member record's; that was replaced in the
  third, below.

### 1.6 Registered a third time: a term with an identity

The second read-only testnet registration,
`5UjzXEJ5sAUesdwPKYi2u7zasGvh8JD6sJ74PxCUB23v`, dated a moderator's term by
their member record's `$updatedAt`, and counted a decision only if it was
written or changed since. A term had no identity of its own, and that broke
both ways:

- The owner could rewrite a serving moderator's record with the same role
  (a new `v`, say): `$updatedAt` moved, and every earlier decision of that
  moderator stopped counting, so the comments they hid showed again.
- A decision of an earlier term and a reappointment written in the same block
  share a timestamp, and passed `>=`.

It never left testnet, so it was replaced, not versioned, and nothing reads
it. In the third registration:

- **A member record never changes** (`documentsMutable: false`, still
  deletable). A new role is a delete and a new record, so a record's `$id` is
  one appointment, which Platform sets and nobody can reuse by rewriting.
- **A decision names it**: `decision.member`, optional, refers to the writer's
  own member record on the same site with role 1. Platform checks it on every
  write, and on every replace, since it is a `deletableDocument` reference.
  The site's owner writes none; their decisions count as before.
- **Readers count a moderator's decision only when its `member` is their
  current record** (`countedDecisions`). There is no time comparison left.
- `decision.site` keeps its rule (the owner, or a current moderator), so a
  stranger or a commenter still cannot write a decision at all.

Platform's rule language says this directly (`refersTo` by `$id` with
`where` equalities on the referring `site` and the writer, and a `const` on
the role, all from protocol 14), so the integer `term` that both sides would
have had to agree on was not needed. Costs: a decision is 34 bytes larger and
reads one more document (see §4); changing a role is a delete and a create
instead of a replace.

## 2. Queries

Every read is proved: `documents.queryWithProof` and
`documents.countWithProof`.

| Need | Query | Index |
| --- | --- | --- |
| A thread's comments, oldest or newest first, paged | `site ==, thread ==`, order by `$createdAt`. The cursor is `<time>.<id>`; if that comment was deleted meanwhile the next page starts from its time | `comment.thread` |
| How many comments a thread holds | count `site ==, thread ==, $createdAt >= 0` | `comment.thread` |
| A site's newest comments; an author's comments | `site ==`; `$ownerId ==`, newest first | `comment.site`, `comment.author` |
| A site's settings | `site ==` | `settings.site` |
| A site's members | `site ==, identity >` the last read, paged by value | `member.identity` |
| One member | `site ==, identity ==` | `member.identity` |
| Every decision on some comments | `site ==, comment in` up to 25 ids, paged | `decision.comment` |
| Every decision on some authors | `site ==, author in` up to 25 ids, paged | `decision.author` |
| One writer's decision on one target | `site ==, comment ==` (or `author ==`), `$ownerId ==` | the same |
| A poll, a site's polls, a vote | `(site, slug)`, `(poll, $ownerId)` | `poll.slug`, `vote.voter` |
| A tally | count `poll ==, v ==` each version the reader reads, `choice in` the options, grouped by choice | `vote.tally` |

A widget reads the first page of a thread and its count, then the settings,
the members, and every decision on the comments read and on their authors:
4 proved queries for a page of up to 25 comments, whoever moderates. Each
"Show more" reads the next page, then the settings, members and decisions
for every comment read so far again. The widget keeps the newest block any
read it has shown was proved at, starting from the block the page's own
name was proved at, and reads again (up to three times) any answer of which
some part is older: a hide proved at block 105 can never be undone by a
"Show more" answered from block 102. The settings, the members and the
decisions are separate queries, and their answers can come from different
blocks; a decision that moved between two of them (a hide on one comment,
then its author unmuted) could be missed by both. When the parts differ, the
widget reads them again, up to three times, until all are one block's. If
the nodes keep answering from different blocks, a widget that shows a thread
keeps what it shows, and one that shows nothing yet draws the last answer
rather than nothing. Of two reads under way, a refresh and a "Show
more", only the one begun last is drawn, and the block a later read must
reach never goes down. It reads everything again when the tab comes back
into view and when the visitor signs in or out. The writers of
decisions are the owner and those who are or were moderators, so a comment
has a few decisions at most, and `countedDecisions` keeps those that count.

### `@dash-sites/core/social`

Free of DOM APIs: it runs in a page, a worker and Node.

- `socialConfig(network, contractId?)`, `SOCIAL_DEPLOYMENTS` (in `config.ts`,
  testnet only), `fillSocialSchema(template, sitesContractId)`.
- `SocialReader`: `listComments`, `countComments`, `getComment`,
  `recentComments`, `commentsBy`, `getSettings`, `listMembers`, `memberOf`,
  `moderation(site)`, `decisions(siteId, { comments, authors })`,
  `decisionOf`, `getPoll`, `listPolls`, `tally`, `voteOf`, `hasVoted`. Each
  returns `{ value, meta }`.
- `SocialWriter` (a HIGH or CRITICAL authentication key, which may be bound
  to the social contract): `postComment`, `signComment` (a comment signed
  once with its id fixed; sending it again sends the same bytes. Its first
  send goes to one node, without the SDK's retries, and only that node's own
  refusal for the nonce leads to signing again at the next nonce: then the
  first bytes were taken nowhere. Any other answer keeps the bytes),
  `deleteComment`, `setMode` (over the settings record at the revision the
  caller read), `putMember` (a new role deletes the record read and writes a
  new one), `removeMember`, `decide(siteId, target, state)` (creates or
  replaces the writer's one decision on the target, naming their current
  member record when they are a moderator, and writes it again when it names
  an earlier one), `moderate` (what `moderationEffect` says an action
  writes), `withdraw`, `createPoll`, `vote`, `forget`. A `guard` given to
  `SocialWriter.on` runs right before anything is signed or sent. Writes
  that carry a name read the name first and refuse one the identity does not
  own, before paying.
- Pure helpers, unit-tested: `*Properties` (the limits Platform would refuse,
  as `SocialInputError`), `decode*`, `tallyFrom`, `moderationOf`,
  `canModerate`, `isListed`, `canComment`, `countedDecisions`, `judge`,
  `seenBy`, `commentsFor`, `moderationEffect` and `usefulActions` (what an
  owner's or moderator's action would make of a comment, by the same rules).
- `@dash-sites/core`: `commentCredits`, `pollCredits` and `SOCIAL_MEASURED`,
  about what a write costs from its actual fields (§4).

## 3. What a page loads

See [§9.1](#91-what-a-page-loads). The SDK is named by hash and fetched from
npm mirrors (VISUAL-BUILDER §5.4, BULK-STORAGE.md), so a site stores nothing
for it, and the shell keeps the checked file for a returning visitor.

## 4. Costs

Measured on testnet at protocol 15 in the rehearsal of §5, from the payer's
proved balance two blocks after each write. A write Platform refuses inside a
block costs its writer about 0.000012 to 0.000016 DASH (0.0001 for a refused
settings record, which reads the other contract's site record first); one
refused before a block costs nothing.

| What | Who pays | DASH |
| --- | --- | --- |
| Registering the contract, read-only | the contract's owner, once per network | 0.345978 (0.345976 for the updatable copy: the lock costs nothing) |
| An update refused because the contract is read-only | the contract's owner | 0.000018 (the owner must hold about 0.34 for Platform to look at it) |
| The first comment of all on a site record (it creates the site's index entries) | the commenter | 0.000938 to 0.000939 |
| The first comment in a thread of a site that already has comments | the commenter | 0.000669 to 0.000775 |
| A later comment or reply | the commenter | 0.000586 to 0.000674 |
| A comment under invited, by someone listed (the rule reads three totals) | the commenter | 0.000592 to 0.000676 |
| Deleting one's comment | refunded to the commenter | -0.000291 to -0.000302 |
| A site's settings, first written | the site's owner | 0.000449 to 0.000450 |
| Changing the mode | the site's owner | 0.000034 to 0.000035 |
| Listing a member | the site's owner | 0.000419 to 0.000499; was 0.000558 while a member record could change |
| Changing a member's role (a delete and a new record) | the site's owner | 0.000290 to 0.000292; was 0.000035 as a replace |
| Taking a member off the list | refunded to the site's owner | -0.000205 to -0.000207; was -0.000492 |
| A moderator's decision, the first on a comment (approve or hide), naming their member record | the moderator | 0.000360 to 0.000456 |
| The owner's decision, the first on a comment | the owner | 0.000253 to 0.000255 |
| Muting an author | the owner or the moderator | 0.000396 to 0.000405 |
| Changing one's decision (hide to show, or back), or writing it again under a new appointment | the owner or the moderator | 0.000029 to 0.000042 |
| Withdrawing one's decision | refunded to its writer | -0.000186 to -0.000335 |
| A poll | the site's owner | 0.000235 to 0.000311 |
| A vote, the first in its poll | the voter | 0.000556 to 0.000563 |
| A later vote | the voter | 0.000390 to 0.000458 |

The third registration (§1.6) costs a moderator a few millionths of a DASH
more per decision (34 bytes more, and one more document read); listing a
member costs less and its removal refunds less, since a record that never
changes keeps no update time; a role change costs about 0.0003 instead of
0.00003. The owner's decisions name no member record and cost what they did.

**What the widgets and the builder say.** A confirmation shows "about" an
estimate from the actual write (`commentCredits`, `pollCredits` in
`packages/core/src/social-costs.ts`): the largest measurement above for a
document of the rehearsal's size, plus 31,700 credits for each further byte
of its own fields, which is what Drive's own estimate (`documentCreateCost`)
adds per byte on this contract, storage and processing. A 2,000-character
comment comes to about 0.0013 DASH, a poll of a 300-character question and
eight 40-character options to about 0.0005. Drive's estimate alone is lower
than what was measured, because it does not count the reads Platform's rules
make, so the base is measured.

Through the widgets and the builder (`e2e/social-widgets.mjs`, testnet,
2026-12-04, two runs on the read-only contract `FqC3fwcX…`,
`comments-demo-2612.dash`), from the payer's balance before and after each
step:

| What | Who pays | DASH |
| --- | --- | --- |
| Publishing the Community template with comments, a poll and a sign-in button, opening the poll and writing approval and a moderator | the site's owner | 0.01977 to 0.02542 |
| Publishing again with "only people you invite" | the site's owner | 0.00318 to 0.00351 |
| Publishing from another browser, taking the moderator off | the site's owner | 0.00316 |
| Publishing an unrelated change (another look) | the site's owner | 0.00641 to 0.00647, of which nothing for who may comment |
| Signing in on the page (the scripted wallet adds a key to the identity) | the visitor, the moderator or the owner | 0.00046 to 0.00057 |
| A comment, a reply | the visitor | 0.00059 to 0.00077 |
| Deleting the reply | refunded to the visitor | -0.00029 to -0.00030 |
| A vote | the visitor | 0.00056 |
| The moderator's comment, shown at once | the moderator | 0.00059 to 0.00066 |
| Approving a comment | the moderator | 0.00036 to 0.00046 |
| Hiding it after approving it (a change of decision) | the moderator | 0.00003 |
| Hiding a waiting comment | the owner | 0.00035 |

## 5. Rehearsal on testnet

`node scripts/social-rehearsal.mjs run --contract <id>` with three testnet
identities: the owner of the `dash-sites` contract, as `demo2026.dash` with
its site record; a second identity, as `outside-demo-2511.dash`, whom the
owner lists as moderator; and a third, as `rawpath2026.dash`, a stranger to
the site. Every refused write was built, signed and sent to one node without
the SDK's own checks, so that Platform judged it, and the script accepts a
refusal only with the consensus code the rule should give. After each step
that changes what a site shows, the script reads the thread, the settings,
the members and the decisions with proofs, and checks the comments each of
the stranger, the second identity and a visitor who is not signed in is
shown, and their status, against what this document says they should be: a
difference fails the run, as a wrong code does.

### 5.1 Every rule, on an updatable copy

The schema was registered updatable as
`E6oLYEbTxgMTKFWbQFucmZdwoGbQ8s7Dh6RYKwiaBd7` (0.345976 tDASH) and the
whole rehearsal run against it on 2026-12-04 (thread `/rehearsal/mx8cj1jx`):
114 rows, 95 writes and 19 checks of what each viewer sees and of the reads.
Every row held. Rows 27, 28, 43 to 52, 58, 67, 68, 73 and 88 to 90 are the ones the
third registration added (§1.6): a decision naming someone else's member
record, a record of another site, a commenter's record or one that is gone;
a moderator's decision that names no record, which Platform takes and
readers do not count; a decision of an earlier appointment changed without
naming the new one; a role change by replace, refused, and as a delete and a
create, including both sent one after the other without waiting. Comments are
tagged c1 to c7 in the order written.

An earlier run on the same copy (thread `/rehearsal/mx8am74d`) found one row
of the script wrong, not a rule: it tried a commenter's decision on a comment
where that identity already had one, and Platform refused it as a duplicate
(40105) before it judged the role. The script was fixed, it now clears the
site's settings and members before a run, and the run above is the third,
whole. That first run is where the first comment of all on the site record
was measured (0.000938, row 1); on the run above the site already had some.

<details><summary>The 114 rows on the updatable copy</summary>

| # | Write or read | Platform, or what each viewer saw | DASH |
| --- | --- | --- | --- |
| 1 | comment by a stranger on a site record that exists, under their own name | accepted | 0.000669 |
| 2 | comment on a made-up site id | refused, 40120: referenced permanent document (contract …, document type site) … not found for path site | 0.000014 |
| 3 | comment under a name the author does not own | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on normalizedLabel) | 0.000016 |
| 4 | comment whose label is not the spelling of the name | refused, 10422: A document of type "comment" breaks its propertyConstraints rule "labelOfName": it does not hold | 0.000016 |
| 5 | reply in the same thread, by the site owner | accepted | 0.000601 |
| 6 | reply naming a comment of another thread | refused, 40127: the document's thread does not agree with the referenced document's thread (where on replyTo) | 0.000016 |
| 7 | reply to a comment that does not exist | refused, 40120: referenced deletable document (own contract, document type comment) … not found for path replyTo | 0.000016 |
| 8 | comment in format version 2, which the contract takes and readers of version 1 skip | accepted | 0.000594 |
| 9 | comment in format version 256 | refused, 10101: JsonSchemaError: 256 is greater than the maximum of 255, path: /v | 0.000000 |
| 10 | comment over 5120 bytes of UTF-8 | refused, 10417: Document field text size 5121 is more than system maximum 5120 | 0.000000 |
| 11 | edit a comment | refused, 10404: Document transition action comment is not mutable and can not be replaced is not supported | 0.000000 |
| 12 | comment on another site of the same owner | accepted | 0.000670 |
| 13 | what each viewer sees: open, no settings | as expected: stranger: c1:shown c2:shown; second: c1:shown c2:shown; nobody: c1:shown c2:shown | |
| 14 | settings by someone other than the site owner | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on site) | 0.000014 |
| 15 | settings by the site owner: approve before showing | accepted | 0.000449 |
| 16 | a second settings record for the same site | refused, 40105: Document … has duplicate unique properties ["site"] with other documents | 0.000014 |
| 17 | settings for a site record that does not exist | refused, 40120: referenced permanent document (contract …, document type site) … not found for path site | 0.000015 |
| 18 | a stranger replaces the owner's settings | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000000 |
| 19 | a stranger deletes the owner's settings | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000012 |
| 20 | settings with a mode beyond one byte | refused, 10101: JsonSchemaError: 256 is greater than the maximum of 255, path: /mode | 0.000000 |
| 21 | comment by a stranger under approve: Platform takes it, readers hold it back | accepted | 0.000596 |
| 22 | what each viewer sees: approve, no members | as expected: stranger: c1:waiting c2:shown c3:waiting; second: c2:shown; nobody: c2:shown | |
| 23 | member listed by someone other than the site owner | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on site) | 0.000014 |
| 24 | the owner lists the second identity as moderator | accepted | 0.000497 |
| 25 | the same identity listed twice | refused, 40105: Document … has duplicate unique properties ["site", "identity"] with other documents | 0.000014 |
| 26 | a member that is not an identity | refused, 40120: referenced identity … not found for path identity | 0.000015 |
| 27 | a replace that changes whom a member names | refused, 10404: Document transition action member is not mutable and can not be replaced is not supported | 0.000000 |
| 28 | a replace that changes a member's role, which only a delete and a create can | refused, 10404: Document transition action member is not mutable and can not be replaced is not supported | 0.000000 |
| 29 | a stranger deletes a member | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000012 |
| 30 | decision by a stranger | refused, 40120: referenced deletable document (own contract, document type member, found by identity, site) … not found for path site | 0.000014 |
| 31 | the moderator approves the waiting comment | accepted | 0.000362 |
| 32 | what each viewer sees: approved by the moderator | as expected: stranger: c1:waiting c2:shown c3:shown; second: c1:waiting c2:shown c3:shown; nobody: c2:shown c3:shown | |
| 33 | a second decision by the same writer on the same comment | refused, 40105: Document … has duplicate unique properties ["site", "comment", "$ownerId"] with other documents | 0.000013 |
| 34 | the moderator changes the approval to a hide | accepted | 0.000033 |
| 35 | what each viewer sees: hidden by the moderator | as expected: stranger: c1:waiting c2:shown c3:hidden; second: c1:waiting c2:shown c3:hidden; nobody: c2:shown | |
| 36 | the owner shows it again, over the moderator's hide | accepted | 0.000255 |
| 37 | what each viewer sees: shown by the owner | as expected: stranger: c1:waiting c2:shown c3:shown; second: c1:waiting c2:shown c3:shown; nobody: c2:shown c3:shown | |
| 38 | decision naming both a comment and an author | refused, 10422: A document of type "decision" breaks its propertyConstraints rule "commentOrAuthor": it does not hold | 0.000000 |
| 39 | decision naming neither a comment nor an author | refused, 10422: A document of type "decision" breaks its propertyConstraints rule "commentOrAuthor": it does not hold | 0.000000 |
| 40 | decision that names a thread, which the type does not have | refused, 10101: JsonSchemaError: additional properties are not allowed (["thread"] were unexpected), path:  | 0.000000 |
| 41 | decision, on one site, about a comment of another site | refused, 40127: the document's site does not agree with the referenced document's site (where on comment) | 0.000015 |
| 42 | decision about a comment that does not exist | refused, 40120: referenced deletable document (own contract, document type comment) … not found for path comment | 0.000015 |
| 43 | decision naming someone else's member record | refused, 40127: the document's $ownerId does not agree with the referenced document's identity (where on member) | 0.000016 |
| 44 | the owner lists the second identity as moderator of the other site | accepted | 0.000499 |
| 45 | decision naming the moderator's member record of another site | refused, 40127: the document's site does not agree with the referenced document's site (where on member) | 0.000015 |
| 46 | the owner takes the second identity off the other site | accepted | -0.000205 |
| 47 | the owner lists themselves as a commenter | accepted | 0.000419 |
| 48 | decision naming a commenter's member record | refused, 40127: the document's { "const": 1 } does not agree with the referenced document's role (where on member) | 0.000016 |
| 49 | the owner takes themselves off the list | accepted | -0.000206 |
| 50 | decision naming a member record that does not exist | refused, 40120: referenced deletable document (own contract, document type member) … not found for path member | 0.000015 |
| 51 | a moderator's hide that names no member record: Platform takes it | accepted | 0.000353 |
| 52 | what each viewer sees: a moderator's hide without their member record does not count | as expected: stranger: c1:waiting c2:shown c3:shown; second: c1:waiting c2:shown c3:shown; nobody: c2:shown c3:shown | |
| 53 | the moderator mutes the stranger | accepted | 0.000405 |
| 54 | what each viewer sees: stranger muted by the moderator: the owner's show still wins on c3 | as expected: stranger: c1:hidden c2:shown c3:shown; second: c1:hidden c2:shown c3:shown; nobody: c2:shown c3:shown | |
| 55 | a stranger deletes the moderator's decision | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000013 |
| 56 | a stranger replaces the moderator's decision | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000000 |
| 57 | the moderator unmutes (deletes the decision) | accepted | -0.000334 |
| 58 | the owner makes the moderator a commenter (a delete and a create) | accepted | 0.000290 |
| 59 | decision by a commenter | refused, 40127: the document's { "const": 1 } does not agree with the referenced document's role (where on site) | 0.000015 |
| 60 | a commenter changes a decision made as moderator | refused, 40127: the document's { "const": 1 } does not agree with the referenced document's role (where on site) | 0.000014 |
| 61 | the owner turns on invited commenters only | accepted | 0.000034 |
| 62 | comment by a stranger under invited | refused, 10422: A document of type "comment" breaks its propertyConstraints rule "invitedOnly": it does not hold | 0.000016 |
| 63 | reply by a stranger under invited | refused, 10422: A document of type "comment" breaks its propertyConstraints rule "invitedOnly": it does not hold | 0.000016 |
| 64 | comment by an invited commenter | accepted | 0.000598 |
| 65 | comment by the site owner under invited | accepted | 0.000599 |
| 66 | comment under invited on another site of the same owner, which is open | accepted | 0.000592 |
| 67 | the owner makes the commenter a moderator again | accepted | 0.000290 |
| 68 | a moderator appointed again changes a decision of the earlier term without naming the new record | refused, 40120: referenced deletable document (own contract, document type member) … not found for path member | 0.000015 |
| 69 | comment by a moderator under invited | accepted | 0.000600 |
| 70 | what each viewer sees: invited | as expected: stranger: c1:waiting c2:shown c3:shown c4:shown c5:shown c6:shown; second: c1:waiting c2:shown c3:shown c4:shown c5:shown c6:shown; nobody: c2:shown c3:shown c4:shown c5:shown c6:shown | |
| 71 | the owner goes back to approve | accepted | 0.000034 |
| 72 | comment by a stranger under approve again | accepted | 0.000594 |
| 73 | the moderator hides the stranger's first comment, writing over their hide without a member record | accepted | 0.000042 |
| 74 | what each viewer sees: before removing the moderator | as expected: stranger: c1:hidden c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; second: c1:hidden c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; nobody: c2:shown c3:shown c4:shown c5:shown c6:shown | |
| 75 | the owner removes the moderator | accepted | -0.000207 |
| 76 | what each viewer sees: after removing the moderator: their decisions stop counting, their comments wait | as expected: stranger: c1:waiting c2:shown c3:shown c5:shown c7:waiting; second: c2:shown c3:shown c4:waiting c5:shown c6:waiting; nobody: c2:shown c3:shown c5:shown | |
| 77 | decision by a removed moderator | refused, 40120: referenced deletable document (own contract, document type member, found by identity, site) … not found for path site | 0.000014 |
| 78 | a removed moderator changes their decision | refused, 40120: referenced deletable document (own contract, document type member, found by identity, site) … not found for path site | 0.000014 |
| 79 | the owner appoints the same identity moderator again | accepted | 0.000497 |
| 80 | what each viewer sees: appointed again: the hide of the earlier term does not come back | as expected: stranger: c1:waiting c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; second: c1:waiting c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; nobody: c2:shown c3:shown c4:shown c5:shown c6:shown | |
| 81 | the moderator hides it again, in the new term | accepted | 0.000034 |
| 82 | what each viewer sees: decided again in the new term | as expected: stranger: c1:hidden c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; second: c1:hidden c2:shown c3:shown c4:shown c5:shown c6:shown c7:waiting; nobody: c2:shown c3:shown c4:shown c5:shown c6:shown | |
| 83 | the owner removes the moderator again | accepted | -0.000207 |
| 84 | a removed moderator deletes their own decision | accepted | -0.000293 |
| 85 | the owner opens comments again | accepted | 0.000034 |
| 86 | the owner withdraws the decision on the formerly waiting comment | accepted | -0.000186 |
| 87 | what each viewer sees: open again, with no decisions | as expected: stranger: c1:shown c2:shown c3:shown c4:shown c5:shown c6:shown c7:shown; second: c1:shown c2:shown c3:shown c4:shown c5:shown c6:shown c7:shown; nobody: c1:shown c2:shown c3:shown c4:shown c5:shown c6:shown c7:shown | |
| 88 | the owner lists the second identity as commenter | accepted | 0.000497 |
| 89 | a delete and a create of one identity's member record, sent one after the other without waiting | as expected: delete accepted; create accepted; the identity is now moderator (record written at block undefined; both were sent after block 771922) | |
| 90 | the owner takes the second identity off the list | accepted | -0.000207 |
| 91 | poll by the site owner | accepted | 0.000235 |
| 92 | poll with a slug the site already has | refused, 40105: Document … has duplicate unique properties ["site", "slug"] with other documents | 0.000014 |
| 93 | poll by someone other than the site owner | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on site) | 0.000014 |
| 94 | poll that closes, by the site owner | accepted | 0.000241 |
| 95 | vote before closesAt | accepted | 0.000562 |
| 96 | edit a poll | refused, 10404: Document transition action poll is not mutable and can not be replaced is not supported | 0.000000 |
| 97 | delete a poll | refused, 10404: Document transition action documents of type poll can not be deleted is not supported | 0.000000 |
| 98 | vote for option 1 | accepted | 0.000563 |
| 99 | vote for option 0 | accepted | 0.000392 |
| 100 | vote in format version 2, which the contract takes and readers of version 1 do not count | accepted | 0.000458 |
| 101 | a reader of version 1 counts only version 1 votes | as expected: tally [1,1] at block 771942, expected [1,1] | |
| 102 | the voter in version 2 has voted, in a format this reader does not read | as expected: voteOf nothing, hasVoted true | |
| 103 | second vote by the same identity, in another version | refused, 40105: Document … has duplicate unique properties ["poll", "$ownerId"] with other documents | 0.000013 |
| 104 | vote on a made-up poll | refused, 40120: referenced permanent document (own contract, document type poll) … not found for path poll | 0.000013 |
| 105 | vote for an option the poll does not have | refused, 10422: A document of type "vote" breaks its propertyConstraints rule "choiceOfPoll": it does not hold | 0.000015 |
| 106 | vote under a name the voter does not own | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on normalizedLabel) | 0.000015 |
| 107 | edit a vote | refused, 10404: Document transition action vote is not mutable and can not be replaced is not supported | 0.000000 |
| 108 | delete a vote | refused, 10404: Document transition action documents of type vote can not be deleted is not supported | 0.000000 |
| 109 | the thread's count holds every comment, the one in a newer format included | as expected: count 8; asc 7 (+1 newer); desc first C4LKnJ next 179635160469; recent on site 5; by stranger 4 | |
| 110 | vote at or after closesAt | refused, 10422: A document of type "vote" breaks its propertyConstraints rule "pollOpen": it does not hold | 0.000015 |
| 111 | a closed poll's tally is final | as expected: tally [0,1], closed true | |
| 112 | delete someone else's comment | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000013 |
| 113 | delete own comment | accepted | -0.000291 |
| 114 | a deleted comment leaves the count | as expected: count after the delete: 7 | |

</details>

Row 89 says what happens to a role change sent as two writes without
waiting: Platform took the delete and then the create, so the identity was
listed again in the new role. The builder does not rely on that order: it
waits for the delete before it writes the new record.

### 5.2 On the read-only contract

The read-only contract has the same template, byte for byte (its hash is
pinned by the tests). `--part rest` ran one write of every kind on it and the
rules readers rely on most: approval, hiding, a commenter's refused decision,
someone else's member record, a moderator's decision without one, a moderator
appointed again and their decision of the earlier term, a mute, invited,
removal, a poll and votes in two versions, and the refused writes that go
with them (thread `/rehearsal/mx8dsleg`, 2026-12-04, 39 rows). Every row
held, and each viewer saw what they should.

<details><summary>The 39 rows on the read-only contract</summary>

| # | Write or read | Platform, or what each viewer saw | DASH |
| --- | --- | --- | --- |
| 1 | comment by a stranger | accepted | 0.000939 |
| 2 | comment under a name the author does not own | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on normalizedLabel) | 0.000016 |
| 3 | settings by the site owner: approve before showing | accepted | 0.000450 |
| 4 | a stranger replaces the owner's settings | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000000 |
| 5 | comment by a stranger under approve | accepted | 0.000582 |
| 6 | what each viewer sees: approve, no members | as expected: stranger: c1:waiting c2:waiting; second: nothing; nobody: nothing | |
| 7 | the owner lists the second identity as moderator | accepted | 0.000498 |
| 8 | a replace that changes whom a member names | refused, 10404: Document transition action member is not mutable and can not be replaced is not supported | 0.000000 |
| 9 | a replace that changes a member's role | refused, 10404: Document transition action member is not mutable and can not be replaced is not supported | 0.000000 |
| 10 | decision by a stranger | refused, 40120: referenced deletable document (own contract, document type member, found by identity, site) … not found for path site | 0.000013 |
| 11 | decision naming someone else's member record | refused, 40127: the document's $ownerId does not agree with the referenced document's identity (where on member) | 0.000015 |
| 12 | a moderator's decision that names no member record: Platform takes it | accepted | 0.000534 |
| 13 | what each viewer sees: a moderator's decision without their member record does not count | as expected: stranger: c1:waiting c2:waiting; second: c1:waiting c2:waiting; nobody: nothing | |
| 14 | the moderator hides the stranger's comment | accepted | 0.000360 |
| 15 | the moderator approves the other comment, writing over the decision without a member record | accepted | 0.000038 |
| 16 | what each viewer sees: one hidden, one approved | as expected: stranger: c1:hidden c2:shown; second: c1:hidden c2:shown; nobody: c2:shown | |
| 17 | the owner makes the moderator a commenter (a delete and a create) | accepted | 0.000292 |
| 18 | a commenter changes a decision made as moderator | refused, 40127: the document's { "const": 1 } does not agree with the referenced document's role (where on site) | 0.000014 |
| 19 | the owner makes the commenter a moderator again | accepted | 0.000292 |
| 20 | what each viewer sees: appointed again: decisions of the earlier term do not count | as expected: stranger: c1:waiting c2:waiting; second: c1:waiting c2:waiting; nobody: nothing | |
| 21 | a decision of the earlier term, changed without naming the new member record | refused, 40120: referenced deletable document (own contract, document type member) … not found for path member | 0.000014 |
| 22 | the moderator hides it again, naming the new member record | accepted | 0.000032 |
| 23 | what each viewer sees: decided again in the new term | as expected: stranger: c1:hidden c2:waiting; second: c1:hidden c2:waiting; nobody: nothing | |
| 24 | the owner turns on invited commenters only | accepted | 0.000035 |
| 25 | comment by a stranger under invited | refused, 10422: A document of type "comment" breaks its propertyConstraints rule "invitedOnly": it does not hold | 0.000016 |
| 26 | the owner mutes the stranger | accepted | 0.000396 |
| 27 | what each viewer sees: muted by the owner | as expected: stranger: c1:hidden c2:hidden; second: c1:hidden c2:hidden; nobody: nothing | |
| 28 | the owner removes the member | accepted | -0.000206 |
| 29 | a removed moderator changes their decision | refused, 40120: referenced deletable document (own contract, document type member, found by identity, site) … not found for path site | 0.000014 |
| 30 | a removed moderator deletes their own decision | accepted | -0.000295 |
| 31 | the owner opens comments again | accepted | 0.000035 |
| 32 | poll by the site owner | accepted | 0.000311 |
| 33 | vote for option 1 | accepted | 0.000557 |
| 34 | vote in format version 2, which the contract takes and readers of version 1 do not count | accepted | 0.000454 |
| 35 | a reader of version 1 counts only version 1 votes | as expected: tally [0,1] at block 772007, expected [0,1] | |
| 36 | the voter in version 2 has voted, in a format this reader does not read | as expected: voteOf nothing, hasVoted true | |
| 37 | second vote by the same identity, in another version | refused, 40105: Document … has duplicate unique properties ["poll", "$ownerId"] with other documents | 0.000013 |
| 38 | delete someone else's comment | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000014 |
| 39 | delete own comment | accepted | -0.000302 |

</details>

Under these, the end-to-end test (§9, VISUAL-BUILDER §7) wrote through the
widgets and the builder on the same contract.

### 5.3 Proof that it is read-only

Registered on 2026-12-04 with `node scripts/social-rehearsal.mjs register
--readonly`, for 0.345978 tDASH. Platform reports `config.readonly: true`
for it, and `packages/core/test/fixtures/social-testnet-contract.json` holds
its bytes as fetched with a proof (version 1, read-only, the schema of the
template, whose hash the tests pin).

`node scripts/social-rehearsal.mjs update --contract <id>` builds an update
to version 2 that adds one optional property to `comment`, which an
updatable contract takes, signs it with the owner's CRITICAL key and sends
it to one node as is, so that Platform judges it, not the SDK, and reads the
stored version afterwards:

```
contract FqC3fwcXH3qCJ7NNCUDGLUMfcMjdzUeGAwsCwTTLZVwB, version 1, readonly true; sending an update to version 2 with one optional property, at protocol 15
refused, 40001: Data Contract FqC3fwcXH3qCJ7NNCUDGLUMfcMjdzUeGAwsCwTTLZVwB is readonly and can't be changed
version now 1; the attempt cost 0.000018 DASH
```

The same command on the updatable copy `E6oLYEbT…` was taken: the copy is
now at version 2 (0.340146 tDASH), so the refusal is the lock and nothing
else. Platform first checks that the owner holds what an update would cost
(about 0.34 DASH) and refuses with 40210 otherwise, before it reads the
lock.

## 6. Differences from the first design

- **No write site.** Each site holds its visitors' keys (§9.3, threat model
  in §9.4).
- **Read-only**, so `v` is not capped at 1 by the contract, and readers skip
  or refuse what they do not know (§1.3).
- **Per-site moderation**: settings, members and decisions replace the
  owner-only `hide` type.
- **Invited is enforced by Platform**, with `countOf` totals, so that strangers
  cannot fill an invited site's threads.

## 7. Registry of formats

Each type's `v` is in the registry in [VERSIONING.md](VERSIONING.md), and
`packages/core/test/fixtures/formats/social-docs-v1.json` holds version 1
documents of all six types as the client wrote them to the read-only testnet
contract, a moderator's decision naming its member record among them.

## 8. Before mainnet

Mainnet registration is not approved. These have to be decided first:

1. **The lock is permanent.** Once registered read-only, no limit, index,
   rule or mistake can be changed on mainnet. Everything in §1 is final.
2. **Protocol 14.** Mainnet runs protocol 14; testnet runs 15, where this was
   rehearsed. Platform documents every keyword used (`refersTo` with
   `anyOf`, with `findBy` on `$ownerId`, and by `$id` with `where` equalities
   and a `const`; `countOf`, `referenced`, `ifThen`, `countPresent`) as
   available from 14, and the schema
   parses under both in the tests, but no write has been judged on 14. If one
   rule behaved differently there, a read-only contract could not be fixed:
   rehearse on a protocol 14 network first (a devnet, or a test in
   `dashpay/platform` like `contract/platform-upgrade-test.patch`), or wait
   for mainnet to reach 15.
3. **No real wallet has been used.** Every sign-in in the tests was answered
   by `e2e/wallet-responder.mjs`. How DashPay shows a request labelled
   "Comments and votes, kept by alice.dash", a key per site, and the
   builder's two-key request, is untested.
4. **Keys held by sites.** Accepted by pasta on 2026-12-03, with the limits
   proposed in each request: 0.01 DASH and 30 days. A dishonest site can use
   its signed-in visitors' keys on other sites until they run out (§9.4).
   Confirm those limits for mainnet.
5. **The thread key** rule (§9.2) is fixed by the first comments written.
6. **The owner identity** is the owner of the mainnet `dash-sites` contract
   (`GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3`), and registration needs
   its CRITICAL key. Cost: about 0.35 DASH, as on testnet. Registering
   read-only is a deliberate change to `scripts/social-rehearsal.mjs`, which
   works on testnet only; the printed id then goes into
   `SOCIAL_DEPLOYMENTS.mainnet`.
7. **What a site stores** for the widgets grew to about 177 KB (60 KB with
   brotli) from 68 KB (25 KB), because signing moved into the site (§9.1).
8. **The meanings pinned at registration** (§1.3, §1.5, §1.6): roles 1 and 2,
   states 1 and 2 and mode 2 mean the same in every version, a member record
   never changes, and a newer version can only reinterpret existing
   properties, never add one. Confirm that later versions can live with that.
9. **Waiting comments stay in the thread index** (§1.5): a stranger who pays
   about 0.0006 DASH per comment slows the reads of an approve-mode thread;
   "invited" is the only setting that keeps them out. Confirm, or ask for a
   different index before the mainnet registration.
10. **A comment is public at once** whatever a site shows (§1.1). The widgets
    and the builder say so; confirm that this is the promise wanted.

## 9. The widgets

Three blocks in the builder's Dash group, each a tag with `v="1"`:

```html
<dash-comments v="1" net="testnet" order="newest" size="10">…</dash-comments>
<dash-poll v="1" net="testnet" slug="p-3f0a9c1e2b4d">…</dash-poll>
<dash-login v="1" net="testnet">…</dash-login>
<script src="/dash-widgets.js" defer></script>
```

The builder publishes each tag with its loading state already drawn, so
nothing moves when the content arrives. Optional attributes: `thread` (a
thread key of the page's own choosing) and `name` (show the threads of
another name's site record). The `writer` attribute of the first design is
gone.

### 9.1 What a page loads

| File | Kept | Size (brotli) | When it loads |
| --- | --- | --- | --- |
| `/dash-widgets.js` | in the site | 6.3 KB (2.0 KB) | every page with a Dash block |
| `/dash-social.js`: draws the widgets and the dialog, knows who is signed in | in the site | 49.5 KB (15.6 KB); was 47.0 KB before the third registration, 33.0 KB with a write site | a page with one of the three tags |
| `/dash-social-read.js`: proved reads (`@dash-sites/core/social` and the name resolver), the connection | in the site | 51.6 KB (18.0 KB); was 48.9 KB, 29.6 KB with a write site | when a comments or poll widget comes within 300 px of view, or the visitor acts |
| `/dash-social-write.js`: App Connect sign-in, the QR code, the checks before paying, signing | in the site | 69.9 KB (24.2 KB); was 67.5 KB; new with the end of the write site | when the visitor signs in or writes |
| `/dash-evo-sdk.js`: `@dashevo/evo-sdk@5.1.0/dist/evo-sdk.module.js` | named in the manifest by size and hashes (`ext`), stored nowhere | 15.0 MB (10.8 MB) | with the reader |

Measured from the testnet build of this branch. The writer's largest parts
are the QR encoder (14.6 KB), App Connect (17 KB with its secp256k1) and
the checks of `flow.ts`.

A page with only the Dash network numbers loads `/dash-widgets.js` and nothing
else; a site with no social block stores none of the other files. A page with
comments loads the reader when a widget comes within 300 px of view, and the
writer only when the visitor signs in or writes. The SDK is the single
`@dashevo/evo-sdk@5.1.0/dist/evo-sdk.module.js` file, named in the manifest
with `ext`; the reasons for the single file over the split one are unchanged.

### 9.2 The thread key

Unchanged, and proposed as the permanent rule (`threadKey` in
`@dash-sites/core/widgets`):

1. The `thread` attribute, if the page's author set one and it is not empty.
2. Otherwise the page's path as the browser has it, percent-encoded, with no
   query and no fragment; a trailing `index.html` removed; and a trailing `/`
   added unless the last segment has a file extension.
3. If the result is 1 to 63 printable ASCII characters it is the key as it
   is. Otherwise the key is `~` and the first 40 hex digits of the SHA-256 of
   its UTF-8 bytes.

### 9.3 Signing in and writing, in the page

1. **Signing in** ("Sign in with Dash", or the first write) opens a dialog
   over the page with a QR code and an "Open in DashPay" link. The request is
   App Connect's: one AUTHENTICATION key of level HIGH bound to
   `dash-sites-social`, proposing a limit of 0.01 DASH and 30 days, labelled
   "Comments and votes, kept by alice.dash" with the page's own name when the
   page is at a Dash Site address (`alice.dash.site`, `alice.id.dashhq.org`,
   `alice.dash`, `alice.localhost`), and with its host name anywhere else
   (the key works on every Dash Site; the label says which site keeps it),
   and a connection id this site keeps, so that a new sign-in on this site
   replaces this site's key and no other. Before the visitor approves, the
   dialog names the origin that will keep the key (`https://alice.dash.site`)
   and says what the key can do: comment, reply, vote and delete their
   comments on any Dash Site; hide, approve and mute where they are a
   moderator; and where they own a site, change who may comment and open
   polls, which can never be taken down. It cannot publish or replace a site.
2. When the wallet answers, the dialog says "Your wallet answered as
   alice.dash", with the identity, the allowance and its end, and a choice of
   name when the identity has several. Only "Yes, keep me signed in" keeps
   the key; "This is not me" drops it. There is no way to paste a key.
3. The key is kept in the site's own `localStorage`, with the network and the
   contract it is for. The script that draws reads only whose it is; the
   script that writes reads the key itself. The page dispatches
   `dash:signin` (with `{ name, identityId }`) and `dash:signout` on
   `document`.
4. **Every write** reads, with proofs, what it touches (the site record of
   the name, read again, not the one the page read when it opened; its
   settings and members, the comment replied to or decided on, the writer's
   own earlier decision, the poll and whether this identity voted) and shows
   what will be written, on which site and thread, as which name, what it
   costs and the identity's credit. The cost is "about" an estimate from the
   actual write: a comment's from its text, thread and name, and whether the
   thread has a comment yet (§4). A comment's confirmation says it
   is public on Dash Platform as soon as it is written, and, under approval,
   that the site shows it once approved. It refuses before paying what cannot
   succeed (`refusal` in `packages/builder/src/widgets/flow.ts`): no name,
   not invited, not a moderator, not the author, a comment gone or
   elsewhere, a reply to a comment the site no longer shows, already voted,
   poll closed, or a name that now shows another site record than the page
   read. An owner's or moderator's action is judged with the rules that draw
   the thread (`moderationEffect`): one that the owner's decision, or another
   moderator's hide or mute, would outrank is refused and says so, and the
   widget does not offer it in the first place. Only a click on the confirm
   button writes, and the confirm reads the name again first.
5. A refusal from Platform is said in plain words with its code after it
   (`explainWriteError`). When an answer never comes, "Try again" first asks
   Platform whether it was written. A comment is signed once, with its id
   known before it is sent: Try again reads that id, and when it is not
   there sends the very same bytes again, which Platform can take at most
   once; when the read fails it says it does not know and sends nothing. A
   visitor who closes the dialog without knowing is told so, and the widget
   keeps looking for that comment by its id. Signing out, or signing in as
   someone else, in another tab ends an open confirmation without writing:
   the confirm reads the site's storage, not what the page last knew, and the
   write reads it again right before it signs or sends anything. Clearing the
   site's storage counts as signing out.
6. The page reads again until Platform shows the change.
7. **Under invited**, a visitor who is not signed in is told "Only people the
   owner of this site invited can comment here", the box is closed, and the
   button offers to sign in. Signed in and not listed, they are told they
   cannot comment here; nothing is offered to sign.
8. **Sign out** deletes the key from the browser and says the wallet still
   lists it until it expires, and can remove it there.
9. A page in a frame signs nothing: it says to open the page in a tab of its
   own.

The site's owner sets the mode and lists moderators and invited commenters
in the builder (VISUAL-BUILDER §10). Publishing writes them with the owner's
social key once the files are stored and before the name points at the new
version, reads them back, and stops there if they cannot be written: a site
published as "approve" or "invited" is never open in between. The builder
reads them back from Platform when a site is opened for editing, and a
publish applies only the owner's edits since then, each checked on its own
(VISUAL-BUILDER §10).

### 9.4 Threat model: keys held by sites

**What a key can do.** A visitor's key for a site is an authentication key
of their identity, bound to `dash-sites-social`. Platform takes it for any
document of that contract, on any site: it can comment, reply, vote, delete
the visitor's comments, and, when the visitor is the owner or a moderator of
some site, hide, approve, mute and change that site's settings or members. It
cannot publish a site, touch any other contract, or move credits. It works
until its budget (proposed 0.01 DASH) is spent, its expiry (proposed 30
days) passes, or the visitor removes it in their wallet.

**Who holds it.** The site's own script, in the site's own storage.

- **A dishonest site** (its owner publishes a script that sends keys away, or
  a site built to collect them) can post, reply, vote and delete as its
  signed-in visitors on every other site, and moderate as them where they
  moderate, until the key runs out. Platform cannot tell which site a key
  was meant for. pasta accepted this knowingly on 2026-12-03, for the limits
  above. What a visitor sees: the wallet's approval sheet, which names the
  site the key is for and its limits, and the wallet's list of keys.
- **An honest site's owner who republishes** a hostile version gets the same
  powers over keys their visitors already gave.
- **Other sites cannot read it.** Each name is its own origin under the
  shell (`alice.dash.site`, `alice.localhost`), and only the site's own
  files, checked against its record, run there.
- **A new owner of the name** does not get it. When the owner changes, the
  shell answers no file of the site in that browser until the name's storage
  there has been cleared, so the new owner's script cannot run while the key
  is still stored (`docs/DESIGN.md`, "A name that changes hands"). This rests
  on the shell: a page of the previous owner's site left open must not be
  given the new owner's files first, and a shell that served them would hand
  over the key. A page left open keeps what its scripts hold in memory; that
  is the previous owner's script and a key it already had. Under a host that
  does not clear storage at all, a new owner would inherit their
  predecessor's visitors' keys until they expire.
- **Comment text, names, questions and options** are only ever text nodes,
  in isolated runs. Script in a comment would steal every visitor's key on
  that site, which is why this matters more now than with a write site.
- **Framing.** A site served by the shell cannot send `frame-ancestors`, so
  the widgets refuse to sign in or write when the page is in a frame.
- **Someone else answers the QR code.** The page shows whose wallet answered
  and keeps the key only on "Yes"; if more than one identity answers, none is
  used (`AmbiguousWalletLogin`).
- **A hostile moderator** decides only while listed: removing them makes
  every decision of theirs stop counting, and appointing them again later
  does not bring those decisions back. An owner cannot make a serving
  moderator's decisions stop counting without removing them: a member record
  cannot be rewritten.
- **Strangers** cannot write moderation of any kind; Platform refuses it.
  Under invited they cannot comment at all; under approve their comments
  wait, and are public on Dash Platform all the same. A stranger who pays for
  many waiting comments (about 0.0006 DASH each, with a name) slows a
  thread's reads, since readers page through the thread index; muting the
  author hides them, and does not take them out of the index (§1.5).
- **The SDK** comes from npm mirrors, checked against the hash in the site's
  manifest by the shell; the page's reads trust the quorum keys of Dash's
  quorum service, as `p2p.dash` does.
- **A site can always lie about its own comments**: it draws them with its
  own script. It cannot write under a name its visitors did not sign in
  with.
