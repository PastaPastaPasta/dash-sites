# Comments and polls: the `dash-sites-social` contract

Status, 2026-12-02: registered and rehearsed on **testnet only**. Testnet
contract: `DR13HPdR18mUjgy4JsMsCuYEZXkvrtcoNd5PVUhzp8Bo`, owned by
`AkhihKhRLGjKB1WTdUG7BWrGnTaTTHcMzdSBsKSJ5GNm`, the owner of the testnet
`dash-sites` contract. Registering it cost 0.264128 tDASH. Nothing is on
mainnet; [§8](#8-before-a-mainnet-registration) lists what has to be decided
first.

An earlier draft of the schema was registered and rehearsed as
`AgwuHFxXS63VsfMmweZiRucwxc4oYiQXm9uVFBbitXWJ` (0.264111 tDASH). It let `v`
go up to 65535 and had no byte cap on `text`; nothing reads it.

This is the data layer of the widgets in [VISUAL-BUILDER.md](VISUAL-BUILDER.md)
§5.2 to §5.6: comments and polls on a Dash Site, written under a DPNS name.
It has three parts:

- the schema template, [`contract/dash-sites-social.v1.json`](../contract/dash-sites-social.v1.json),
  pinned by `packages/core/test/social-contract.test.ts`;
- the client, `@dash-sites/core/social` (`packages/core/src/social.ts`);
- the rehearsal, `scripts/social-rehearsal.mjs`, which writes every rule on
  testnet, accepted and refused, and prints what each write cost.

The widget UI, the script that shows comments in a page and the write site are
not built yet.

## 1. The contract

One contract with four document types. It is separate from `dash-sites` so
that a key for commenting can never publish or replace a site. It is
registered by the identity that owns the network's `dash-sites` contract,
because App Connect grants keys for several contracts in one approval only
when they share an owner (VISUAL-BUILDER §5.5). The contract declares no
moderation, no tokens, no groups and no fees. It is updatable, as
`dash-sites` is.

The schema is a template. Its `site` references name the `dash-sites`
contract, whose id differs per network, so the file holds the placeholder
`DASH_SITES_CONTRACT_ID`. `fillSocialSchema(template, id)` puts in the
network's id before registration. The DPNS contract has the same id on every
network, so it is written out.

```
comment   immutable, deletable by its author, not transferable
  site                       32 bytes  $id of a dash-sites site record; it must exist
  thread                     string    1-63 printable ASCII: a page path or a key the page chose
  normalizedParentDomainName string    "dash"
  normalizedLabel            string    the author's DPNS name; the author must own it
  label                      string    that name as DPNS spells it, e.g. Alice; must equal the domain's label
  text                       string    1-2000 characters, at most 5120 bytes of UTF-8
  replyTo                    32 bytes  optional: a comment on the same site and thread
  v                          integer   format version: 1, and the contract allows no other yet
  $createdAt                           required
  index thread  (site, thread, $createdAt), rangeCountable
  index site    (site, $createdAt)
  index author  ($ownerId, $createdAt)

hide      immutable, deletable by the site's owner (that is how a hide is undone), not transferable
  site     32 bytes  $id of a site record the writer wrote
  comment  32 bytes  a comment on that site            } exactly one of the two
  author   32 bytes  an identity id                    }
  v        integer   format version, 1
  $createdAt         required
  unique index comment (site, comment), skipIfAbsent
  unique index author  (site, author), skipIfAbsent

poll      immutable, never deleted, not transferable
  site      32 bytes  $id of a site record the writer wrote
  slug      string    1-63 of a-z, 0-9 and -; one poll per slug per site
  question  string    1-300 characters
  options   strings   2 to 8 distinct, 1-100 characters each
  closesAt  integer   optional: block time in ms from which votes are refused
  v         integer   format version, 1
  $createdAt          required
  unique index slug (site, slug)

vote      immutable, never deleted, not transferable
  poll                       32 bytes  $id of a poll; it must exist and be open
  choice                     integer   0-7, an index into the poll's options
  normalizedParentDomainName string    "dash"
  normalizedLabel            string    the voter's DPNS name; the voter must own it
  label                      string    that name as DPNS spells it
  v                          integer   format version, 1
  $createdAt                           required
  unique index voter (poll, $ownerId)
  index tally (poll, choice), countable
```

### The rules Platform checks, and how

| Rule | Mechanism | Refused with |
| --- | --- | --- |
| A comment is on a site record that exists | `comment.site` refers to the `dash-sites` `site` type as a `permanentDocument`, by `$id`. Site records are never deleted (`canBeDeleted: false` in `dash-sites`), so the reference never dangles | 40120 |
| A comment or vote carries a name its writer owns at write time | `normalizedLabel` refers to the DPNS `domain` found by `(normalizedParentDomainName, normalizedLabel)`, `where $ownerId == $ownerId`: the mechanism `site.normalizedLabel` uses in `dash-sites` (DESIGN §3) | 40127 (another identity's name); 40120 for a name nobody holds, as PR #14 saw for site records |
| The name is spelled as DPNS has it | rule `labelOfName`: `label` equals the found domain's `label`. Readers show `label` and need no DPNS read | 10422 |
| A reply answers a comment of the same site and thread | `replyTo` refers to a `comment` as a `deletableDocument`, `where site == site, thread == thread` | 40120, 40127 |
| Only the site's owner hides | `hide.site` refers to the site record `where $ownerId == $ownerId`: the writer must be the identity that wrote the record | 40127 |
| A hidden comment is on that site | `hide.comment` refers to a `comment` `where site == site` | 40120, 40127 |
| A hide names one comment or one author | rule `commentOrAuthor`: `countPresent(comment, author) == 1` | 10422 |
| A comment or an author is hidden once per site | unique indexes `(site, comment)` and `(site, author)`; `skipIfAbsent` keeps a hide that names only one of the two out of the other index | 40105 |
| Only the site's owner opens a poll; one poll per slug per site | `poll.site` refers to the site record `where $ownerId == $ownerId`; unique index `(site, slug)` | 40127, 40105 |
| A vote is for a poll that exists | `vote.poll` refers to `poll` as a `permanentDocument` | 40120 |
| A vote names an option the poll has | rule `choiceOfPoll`: `choice < count(poll.options)`, read from the referenced poll | 10422 |
| No vote at or after `closesAt` | rule `pollOpen`: the poll has no `closesAt`, or the vote's `$createdAt` (the block time of the write, set by consensus) is before it | 10422 |
| One vote per identity per poll | unique index `(poll, $ownerId)` | 40105 |
| Comments, hides, polls and votes are never edited | `documentsMutable: false` | 10404 |
| Polls and votes are never deleted; a comment is deleted only by its author, a hide only by the site's owner | `canBeDeleted` per type; Platform takes a delete only from a document's owner | 10404, 40102 |
| A comment's text is at most 5120 bytes | `maxBytes: 5120`. Platform stores no string over 5120 bytes anyway, and that check comes first; `maxLength: 2000` alone would have promised 2000 emoji | 10417 |
| Nobody writes a format version readers do not know yet | `v` has `maximum: 1`. A contract update can raise it (up to 255, the width it is stored in) when version 2 is defined | 10101 |

Every code above but that 40120 was observed on testnet in the rehearsal (§5).

### What readers must check

Platform cannot check these; `@dash-sites/core/social` and the widget do.

- **Which site record.** Comments belong to a site record, not to a name.
  A widget reads the name with the proved read every page already does (the
  name's DPNS domain and its current owner's record, DESIGN §4), and shows
  the threads of that record. When a name changes hands its new owner writes
  a new record, so its threads start empty, and the previous owner's hides
  and polls stay with the previous record.
- **Hidden comments.** A reader leaves out every comment a `hide` of the site
  names, and every comment of an author a `hide` names (`visibleComments`).
  Platform only guarantees that each hide was written by the identity that
  wrote the site record.
- **The name is the name at write time.** A comment or vote shows the name its
  author owned when writing. If the name was sold since, the comment still
  carries it. A reader that wants to say so has to read the name's current
  owner (one more proved read).
- **Text is text.** `text`, `question`, `options` and `label` are shown as
  text, never as HTML.
- **Hides apply to their site.** `visibleComments` matches each hide to the
  comment's site, so the hides of one site never hide a comment on another.
- **Newer formats.** Every document carries `v`, and the contract takes no
  `v` above 1 until an update allows it. Once one does, older readers meet
  newer documents. A hide or a poll comes from the site's owner, so the
  client refuses a newer one as a whole (`NewerSocialFormatError`), as for a
  site record. A comment or a vote comes from anyone with a name, so one
  newer document must not break a thread: the client leaves it out and counts
  it in the page's `newer`, and a widget says "n comments need a newer
  version" (VERSIONING.md).
- **Bidirectional and control characters.** `text`, `question` and `options`
  have no pattern, so they may hold any Unicode, U+202E included. A widget
  shows each in its own isolated run (`dir="auto"`, `unicode-bidi: isolate`).
- **Closed or not.** A tally is final once the block it was proved at is at or
  past `closesAt` (`tally.closed`). Platform has already refused every later
  vote, so the counts need no filtering.
- **Counts include hidden comments.** `countComments` counts what the thread
  index holds; hiding does not remove anything. Deleting does.
- **Polls measure sentiment.** One vote per identity, and an identity costs
  little: say so in the widget (VISUAL-BUILDER §6).

### Terms fixed at registration

A contract update can add document types and optional properties and loosen
limits (VERSIONING.md, "Changing the contract"). For the four types above it
can never change:

- **Indexes.** The queries in §2 are all there will be for these types. A new
  query needs a new document type. Two that were left out on purpose: replies
  of one comment (a reader groups a thread's page by `replyTo`), and comments
  of a thread without the hidden ones (no index can know about hides).
- **`rangeCountable` on the thread index** gives the per-thread count; a
  separate countable `(site, thread)` index would cost about 0.0001 DASH more
  per comment.
- **Mutability and deletion.** Comments, hides, polls and votes are never
  replaced. Comments and hides can be deleted by their owners; polls and
  votes never, so that a poll's question and options cannot change under its
  votes and a vote cannot be taken back.
- **The references** listed above, including the reference into `dash-sites`
  with that contract's id, and the two into DPNS. Like `dash-sites`, the DPNS
  references declare names deletable. If a protocol version ever makes DPNS
  names permanent, Platform refuses every comment and vote, and these types
  need a new contract. The existing test that checks both networks' DPNS
  declares names deletable covers this contract too.
- **`propertyConstraints`** (`labelOfName`, `commentOrAuthor`, `choiceOfPoll`,
  `pollOpen`).
- **`maxBytes` on `text`**: it can be raised or removed later, never added
  or lowered. **`v` up to 1**: an update can raise it, but only to 255, the
  width the value is stored in.
- **Patterns and enums**: `thread`, `slug`, the name properties. Limits can
  only be raised later.
- **No moderation.** Nobody but a document's owner can remove it. A moderated
  type would be a new type, and moderation can only be declared when a
  contract is created (VISUAL-BUILDER §8, decision 3, recommended none).
- **`signatureSecurityLevelRequirement`** is the default, HIGH: the level of
  the key App Connect grants (`packages/core/src/connect.ts`).

## 2. Queries

Every read is proved. The client uses two SDK entry points:
`documents.queryWithProof` and `documents.countWithProof`.

| Need | Query | Index |
| --- | --- | --- |
| A thread's comments, oldest or newest first, paged | `site ==, thread ==`, order by `$createdAt` asc or desc. The page cursor is `<time>.<id>` of the last comment: the next page starts after that id, or, if that comment was deleted meanwhile (Platform then answers "startAfter document not found"), from its time, past the comments of that block up to its id. Comments of one block share a time and come in id order | `thread` |
| How many comments a thread holds | count, `site ==, thread ==, $createdAt >= 0` | `thread` (range count on its last property) |
| A site's newest comments across threads (the owner's moderation view) | `site ==`, order by `$createdAt` desc | `site` |
| An author's comments | `$ownerId ==`, order by `$createdAt` desc | `author` |
| All hides of a site | `site ==, comment >` the last comment id read (from `0…0`), and the same for `author`: paged by value, so an unhide meanwhile does not break it. Drive has a rule that allows only `==` and `in` on identifiers, which it applies to subscription filters and not, at 5.1.1, to document queries; if a later version applies it here, this read needs the `in` form | `comment`, `author` of `hide` |
| A site's poll by slug; its polls | `site ==, slug ==`; `site ==` order by `slug` | `slug` |
| A tally | count, `poll ==, choice in [0…n-1]`, grouped by `choice`: one proof, one count per option | `tally` |
| Has this identity voted | `poll ==, $ownerId ==` | `voter` |

### `@dash-sites/core/social`

Free of DOM APIs: it runs in a page, a worker and Node.

- `socialConfig(network, contractId?)`, `SOCIAL_DEPLOYMENTS` (in
  `config.ts`, testnet only), `fillSocialSchema(template, sitesContractId)`.
- `SocialReader.connect(config)`, or `new SocialReader(sdk, config)` over an
  open SDK:
  `listComments(siteId, thread, { order, limit, startAfter })`,
  `countComments(siteId, thread)`, `recentComments(siteId, page)`,
  `commentsBy(authorId, page)`, `listHides(siteId)`, `getPoll(siteId, slug)`,
  `listPolls(siteId, page)`, `tally(poll)`, `voteOf(pollId, voterId)`,
  `hasVoted(pollId, voterId)`. Each returns `{ value, meta }`, where `meta` is
  the block the proof is from. A page is `{ items, next?, newer }`: pass
  `next` as `startAfter` for the following page.
- `SocialWriter.connectAs(config, credentials)` or `SocialWriter.on(sdk,
  config, credentials)`, with a HIGH or CRITICAL authentication key, which
  may be bound to the social contract: `postComment`, `deleteComment`,
  `hide(siteId, { commentId } | { authorId })`, `unhide(hideId)`,
  `createPoll`, `vote(poll, choice, label)`, `forget()`. Writes that carry a
  name read the name first and refuse one the identity does not own, before
  paying. `SocialWriter.on` takes optional SDK `PutSettings` for every write.
- Pure helpers, unit-tested without a network: `commentProperties`,
  `hideProperties`, `pollProperties`, `voteProperties` (the limits Platform
  would refuse, in characters and in UTF-8 bytes, as `SocialInputError`), `decodeComment`, `decodeHide`,
  `decodePoll`, `decodeVote` (refuse a newer `v`), `tallyFrom` and
  `visibleComments`.

## 3. What a page loads to read comments

The client itself is small: bundled for the browser with esbuild, the social
module and what it pulls from core (the bundled DPNS and `dash-sites`
contract snapshots, the quorum hook) come to about 19 KB minified. The SDK is
the weight:

| SDK file | Size | Brotli |
| --- | --- | --- |
| `@dashevo/evo-sdk@5.1.0/dist/evo-sdk.module.js` (JS and the WebAssembly in one file, as `p2p.dash` loads it today) | 15.0 MB | 10.8 MB |
| or `@dashevo/wasm-sdk@5.1.0/dist/raw/wasm_sdk_bg.wasm` | 31.6 MB | 7.8 MB |
| plus `@dashevo/wasm-sdk@5.1.0/dist/raw/wasm_sdk.no_url.js` | 1.6 MB | 0.11 MB |

The split form is about 3 MB smaller over the wire. Either way the files are
named by hash in the site's manifest and fetched from npm mirrors
(VISUAL-BUILDER §5.4, BULK-STORAGE.md), so a site stores nothing for them,
and the shell keeps the checked file for a returning visitor. The SDK
fetches the social contract itself, with a proof, on the first query.

## 4. Costs

Measured on testnet at protocol 15, in the rehearsal runs of §5 (they agree
to within a few millionths of a DASH). A write Platform refuses inside a
block costs its writer 0.000012 to 0.000016 DASH; one refused before a block
(a schema, size, mutability or rule check that needs no read) costs nothing.
Deleting refunds most of what the storage cost.

| What | Who pays | DASH |
| --- | --- | --- |
| Registering the contract | the contract's owner, once per network | 0.264128 (Platform's fee of 0.26 for 4 types and 8 indexes, plus processing) |
| A comment that starts a thread | the commenter | 0.000669 to 0.000670 |
| A reply in that thread | the commenter | 0.000602 |
| The first comment of all on a site record, in a new contract (it creates the site's index entries) | the commenter | 0.000945 |
| Deleting one's comment | refunded to the commenter | -0.000302 to -0.000304 |
| Hiding a comment | the site's owner | 0.000240 |
| Muting an author | the site's owner | 0.000272 to 0.000273 |
| Unhiding (deleting a hide) | refunded to the site's owner | -0.000129 |
| A poll | the site's owner | 0.000239 to 0.000243 |
| The first vote in a poll (it creates the poll's tally entries) | the voter | 0.000503 to 0.000509 |
| A later vote in the same poll | the voter | 0.000393 |

The sketch in VISUAL-BUILDER §5.6 guessed 0.000265 DASH for a 100-byte
document; a comment costs about two and a half times that, for its three
indexes and its name check. Votes and polls are never deleted, so nothing is
refunded for them.

## 5. Rehearsal on testnet

`node scripts/social-rehearsal.mjs run` with the two testnet identities: the
owner of the `dash-sites` contract, as `demo2026.dash` with its site record,
and a second identity, as `outside-demo-2511.dash`. Every refused write was
built, signed and sent to one node without the SDK's own checks, so that
Platform judged it, and the script accepts a refusal only with the consensus
code the rule should give. A write refused inside a block pays its fee; one
refused before a block (10101, 10404, 10417, and 10422 for a rule that reads
no other document) costs nothing. Run of 2026-12-02 on thread
`/rehearsal/mx6poubj`:

| # | Write | Platform | DASH |
| --- | --- | --- | --- |
| 1 | comment on a site record that exists, under the author's own name | accepted | 0.000670 |
| 2 | comment on a made-up site id | refused, 40120: referenced permanent document (dash-sites `site`) … not found for path site | 0.000013 |
| 3 | comment under a name the author does not own | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on normalizedLabel) | 0.000015 |
| 4 | comment whose label is not the spelling of the name | refused, 10422: A document of type "comment" breaks its propertyConstraints rule "labelOfName": it does not hold | 0.000015 |
| 5 | reply in the same thread | accepted | 0.000602 |
| 6 | reply naming a comment of another thread | refused, 40127: the document's thread does not agree with the referenced document's thread (where on replyTo) | 0.000016 |
| 7 | reply to a comment that does not exist | refused, 40120: referenced deletable document (own contract, document type comment) … not found for path replyTo | 0.000016 |
| 8 | comment in a format version newer than the contract allows | refused, 10101: JsonSchemaError: 2 is greater than the maximum of 1, path: /v | 0.000000 |
| 9 | comment over 5120 bytes of UTF-8 | refused, 10417: Document field text size 5121 is more than system maximum 5120 | 0.000000 |
| 10 | edit a comment | refused, 10404: Document transition action comment is not mutable and can not be replaced is not supported | 0.000000 |
| 11 | comment on another site of the same owner | accepted | 0.000669 |
| 12 | hide by someone other than the site owner | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on site) | 0.000013 |
| 13 | hide a comment, by the site owner | accepted | 0.000240 |
| 14 | hide the same comment twice | refused, 40105: Document … has duplicate unique properties ["site", "comment"] with other documents | 0.000014 |
| 15 | hide naming both a comment and an author | refused, 10422: A document of type "hide" breaks its propertyConstraints rule "commentOrAuthor": it does not hold | 0.000000 |
| 16 | hide naming neither a comment nor an author | refused, 10422: A document of type "hide" breaks its propertyConstraints rule "commentOrAuthor": it does not hold | 0.000000 |
| 17 | hide a comment of a site record that does not exist | refused, 40120: referenced permanent document (dash-sites `site`) … not found for path site | 0.000015 |
| 18 | hide, on one site, a comment of another site | refused, 40127: the document's site does not agree with the referenced document's site (where on comment) | 0.000015 |
| 19 | mute an author, by the site owner | accepted | 0.000273 |
| 20 | mute the same author twice | refused, 40105: Document … has duplicate unique properties ["site", "author"] with other documents | 0.000014 |
| 21 | unhide (delete a hide), by the site owner | accepted | -0.000129 |
| 22 | delete a hide, by someone else | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000012 |
| 23 | poll by the site owner | accepted | 0.000239 |
| 24 | poll with a slug the site already has | refused, 40105: Document … has duplicate unique properties ["site", "slug"] with other documents | 0.000014 |
| 25 | poll by someone other than the site owner | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on site) | 0.000013 |
| 26 | poll that closes, by the site owner | accepted | 0.000243 |
| 27 | vote before closesAt | accepted | 0.000503 |
| 28 | edit a poll | refused, 10404: Document transition action poll is not mutable and can not be replaced is not supported | 0.000000 |
| 29 | delete a poll | refused, 10404: Document transition action documents of type poll can not be deleted is not supported | 0.000000 |
| 30 | vote | accepted | 0.000509 |
| 31 | second vote by the same identity | refused, 40105: Document … has duplicate unique properties ["poll", "$ownerId"] with other documents | 0.000012 |
| 32 | vote by the site owner | accepted | 0.000393 |
| 33 | vote on a made-up poll | refused, 40120: referenced permanent document (own contract, document type poll) … not found for path poll | 0.000012 |
| 34 | vote for an option the poll does not have | refused, 10422: A document of type "vote" breaks its propertyConstraints rule "choiceOfPoll": it does not hold | 0.000015 |
| 35 | vote under a name the voter does not own | refused, 40127: the document's $ownerId does not agree with the referenced document's $ownerId (where on normalizedLabel) | 0.000015 |
| 36 | edit a vote | refused, 10404: Document transition action vote is not mutable and can not be replaced is not supported | 0.000000 |
| 37 | delete a vote | refused, 10404: Document transition action documents of type vote can not be deleted is not supported | 0.000000 |
| 38 | vote at or after closesAt | refused, 10422: A document of type "vote" breaks its propertyConstraints rule "pollOpen": it does not hold | 0.000015 |
| 39 | delete someone else's comment | refused, 40102: Provided document … owner ID … mismatch with existing … | 0.000012 |
| 40 | delete own comment | accepted | -0.000302 |

The same run proved the reads: the thread's count (2, then 1 after the
delete), the thread oldest and newest first with paging, the site's recent
comments, an author's comments, the site's hides, and both tallies (`[1,1]`
for the open poll; `[0,1]` and `closed: true` for the other once it closed).

## 6. Differences from the sketch in VISUAL-BUILDER §5.3

- **The name is three properties.** `findBy` needs every property of the DPNS
  unique index, and it reads properties, not constants, so a comment and a
  vote carry `normalizedParentDomainName` (always `dash`, by `enum`) next to
  `normalizedLabel`. They also carry `label`, which Platform holds to the
  domain's spelling, so readers show `Alice.dash` and not `a11ce.dash`.
- **Closing is enforced by Platform.** The sketch allowed for readers counting
  only votes up to `closesAt`. Protocol 14 and later let a rule read the
  referenced poll, so `pollOpen` refuses a late vote, and the tally index is
  `(poll, choice)` without `$createdAt`.
- **Platform also checks** that a reply is in its parent's thread, that a
  hidden comment is on the hiding owner's site, that a hide names exactly one
  target and is not a duplicate, and that a vote's choice is one of the
  poll's options. None of these were in the sketch.
- **`thread` is at most 63 printable ASCII characters**, the limit of an
  indexed string. A widget must map a longer or non-ASCII page path to a key
  that fits, and must do it the same way forever.
- **A poll without `closesAt` never closes**, since polls cannot be edited.

## 7. Registry of formats

Each type's `v` is in the registry in [VERSIONING.md](VERSIONING.md), and
`packages/core/test/fixtures/formats/social-v1.json` holds version 1
documents as the client wrote them to testnet.

## 8. Before a mainnet registration

Registration is permanent on mainnet, and these have to be decided first:

1. **Protocol 14.** Mainnet runs protocol 14; this was rehearsed on testnet at
   protocol 15. Platform documents every keyword used here as available from
   protocol 14, and the schema parses under both, but no write has been
   judged on 14. Rehearse there (a protocol 14 devnet, or a test in
   `dashpay/platform` like `contract/platform-upgrade-test.patch`), or wait
   for mainnet to reach 15.
2. **The thread key.** How a page path becomes a `thread` (case, trailing
   slash, query strings, paths over 63 characters or not ASCII) is fixed by
   the first comments written and has to be the widget's rule forever.
3. **Limits.** 2,000 characters and 5,120 bytes per comment, 300 characters
   per question, 100 per option, 2 to 8 options. They can be raised later
   (the byte cap only up to Platform's 5,120) but never lowered.
4. **No pattern on free text.** Control and bidirectional characters are
   allowed in comments, questions and options for good, and readers isolate
   them. A pattern can only be set at registration.
5. **Polls that never close.** Allowed now. The alternative is a required
   `closesAt`.
6. **Votes and comments need a DPNS name**, so an identity without one can
   neither comment nor vote. That is the design, and it is fixed.
7. **No moderators** (VISUAL-BUILDER §8, decision 3). Fixed.
8. **Updatable or read-only**, as for `dash-sites` (VERSIONING.md, "Pending
   decisions"). This branch registered it updatable.
9. **The owner identity** is the owner of the mainnet `dash-sites` contract
   (`GCSi8NkjXyRpLC7FsEnCfx5ntmWZ16bD2t9zc4JiT4X3`), and registration needs
   its CRITICAL key. Cost: about 0.2641 DASH, as on testnet.
10. **The widget name** (VISUAL-BUILDER §8, decision 5) is independent of the
   contract but ships with it.

To register, once decided: `node scripts/social-rehearsal.mjs register`
works on testnet only; a mainnet registration is a deliberate change to that
script, then the printed id goes into `SOCIAL_DEPLOYMENTS.mainnet`.
