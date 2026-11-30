import { fromHex } from '../bytes.js';
import { bestBlockHeight, blockHeaders, masternodeListDiff, type DapiOptions } from './dapi.js';
import { DGW_WINDOW, extend, serializeState, stateFromHeaders, type BlockHeader, type ChainNetwork, type ChainState } from './header.js';
import { PLATFORM_LLMQ, listRoots, parseCoinbase, verifyDiff, verifyHead, type ListHead, type MnListDiff, type NodeAddress, type VerifiedQuorum } from './mnlist.js';
import { ChainError, LinkError, toDisplay } from './wire.js';

export interface Checkpoint {
  network: ChainNetwork;
  /** Height of the last header. */
  height: number;
  /** The last 24 headers up to and including `height`, hex. */
  headers: string[];
}

export interface StoredQuorum extends VerifiedQuorum {
  /** Core height of the list it was last proven in. */
  provenAt: number;
  /** Hash of the block at `provenAt`, to check the key against a chain that replaced that block. */
  provenBlockHash: string;
}

/** What a sync proved, kept between sessions so the next one starts from it. */
export interface ChainSnapshot {
  version: 1;
  network: ChainNetwork;
  /** The verified header chain's tip and the headers DGW needs to extend it. */
  chain: Checkpoint;
  /** Block whose masternode list the quorums come from. */
  listHeight: number;
  listBlockHash: string;
  /** Platform quorums of the latest list first, then older ones still kept. */
  quorums: StoredQuorum[];
  /** Platform endpoints from the chain-verified masternode list. */
  nodes: NodeAddress[];
  /** What the latest lists read in full proved, by their roots, so a later list with the same roots is proven by its head alone. */
  bodies?: ProvenBody[];
  /** Nodes to pass as {@link SyncOptions.learnedSeeds} next time, from {@link learnSeeds}. Keep them apart from the snapshot, so they outlive it. */
  learnedSeeds?: NodeAddress[];
  /** Wall-clock time of the sync, ms. */
  syncedAt: number;
}

/** The DAPI calls a sync makes, replaceable in tests. */
export interface Dapi {
  bestBlockHeight: typeof bestBlockHeight;
  blockHeaders: typeof blockHeaders;
  masternodeListDiff: typeof masternodeListDiff;
}

export interface SyncOptions extends DapiOptions {
  network: ChainNetwork;
  checkpoint: Checkpoint;
  /** Nodes to ask when the snapshot has none: the bundled seeds. */
  seeds: readonly NodeAddress[];
  /**
   * Nodes of earlier proven lists, kept apart from the snapshot (its `learnedSeeds`). They share the
   * seeds' role, so a build whose bundled seeds have all gone away still starts, even without a snapshot.
   */
  learnedSeeds?: readonly NodeAddress[];
  previous?: ChainSnapshot;
  onProgress?: (message: string) => void;
  random?: () => number;
  dapi?: Dapi;
}

const RANGE = 2000;
/** Nodes asked for the same headers at once: the fastest to stream them decides how long a sync waits. */
const HEADER_RACE = 3;
const HEADER_HEDGE_MS = 1000;
/** Racers the hedge adds up to; a racer that failed is still replaced past it. */
const HEADER_RACE_MAX = 5;
const KEEP_QUORUMS = 64;
const KEEP_HEADERS = 2048;
/** How far below the verified tip the stored chain stays, so a reorg of the last blocks does not strand it. */
export const STORED_DEPTH = 12;
/** A quorum key or node is used only if every proven list holds it, and at least this many were proven. */
export const CORROBORATING_LISTS = 2;
/** Nodes asked for their tip in a round; two of them always come from the seeds. */
const ASK = 6;
const SEEDS_PER_ROUND = 2;
const LISTS_ASKED = 2;
const SPARE_LISTS = 1;
const SEED_LIST_GRACE_MS = 5000;
/** How long nodes whose list heads match one being read wait for it before one of them reads its own. */
const LIST_HEDGE_MS = 2500;
const ROUNDS = 2;

export const SNAPSHOT_VERSION = 1;

/** A copy of `items` in random order (Fisher-Yates). */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const stateOf = (network: ChainNetwork, from: Checkpoint): ChainState => {
  if (from.network !== network) throw new ChainError('checkpoint is for another network');
  return stateFromHeaders(network, from.height, from.headers.map(fromHex));
};

/** Verified headers by height, newest kept, so a diff's block can be looked up after the chain moved on. */
class Recent {
  private readonly byHeight = new Map<number, BlockHeader>();
  constructor(state: ChainState) {
    this.add(state.window, state.height);
  }
  add(headers: readonly BlockHeader[], lastHeight: number): void {
    headers.forEach((header, i) => this.byHeight.set(lastHeight - headers.length + 1 + i, header));
    for (const height of this.byHeight.keys()) if (height <= lastHeight - KEEP_HEADERS) this.byHeight.delete(height);
  }
  get(height: number): BlockHeader | undefined {
    return this.byHeight.get(height);
  }
  /** The state at `height`, if the headers DGW needs up to it are kept. */
  stateAt(network: ChainNetwork, height: number): ChainState | undefined {
    const window: BlockHeader[] = [];
    for (let h = height - DGW_WINDOW + 1; h <= height; h++) {
      const header = this.byHeight.get(h);
      if (!header) return undefined;
      window.push(header);
    }
    return { network, height, window };
  }
}

/** Tips wanted before the sync goes on; it also goes on after `TIP_GRACE_MS` with `CORROBORATING_LISTS` of them. */
const TIPS_WANTED = 4;
const TIP_GRACE_MS = 2500;

/**
 * The tips of the first nodes to answer, so that one hung node does not hold the sync; the rest are
 * cancelled, and returned so the next round can ask them again. A seed's tip is waited for until the
 * grace period ends, so that a stored list that answers fastest cannot keep the seeds out.
 */
async function firstTips(nodes: readonly NodeAddress[], seeds: ReadonlySet<NodeAddress>, dapi: Dapi, options: DapiOptions): Promise<{ tips: Tip[]; cancelled: NodeAddress[] }> {
  const cancel = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal;
  const tips: Tip[] = [];
  const failed = new Set<NodeAddress>();
  const seedAsked = nodes.some((node) => seeds.has(node));
  await new Promise<void>((done) => {
    let pending = nodes.length;
    let graceOver = false;
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done();
    };
    const enough = (): boolean => {
      if (pending === 0) return true;
      const seedIn = !seedAsked || tips.some((tip) => tip.seed);
      if (tips.length >= Math.min(TIPS_WANTED, nodes.length) && seedIn) return true;
      return graceOver && tips.length >= CORROBORATING_LISTS;
    };
    const timer = setTimeout(() => {
      graceOver = true;
      if (enough()) finish();
    }, TIP_GRACE_MS);
    if (nodes.length === 0) finish();
    for (const node of nodes) {
      dapi
        .bestBlockHeight(node, { ...options, signal })
        .then((height) => {
          if (!finished) tips.push({ node, height, seed: seeds.has(node) });
        })
        .catch(() => {
          if (!finished) failed.add(node);
        })
        .finally(() => {
          pending--;
          if (!finished && enough()) finish();
        });
    }
  });
  cancel.abort();
  return { tips: [...tips], cancelled: nodes.filter((node) => !failed.has(node) && !tips.some((tip) => tip.node === node)) };
}

/** The Platform quorums and nodes of a list proven in full, and the roots its coinbase commits to. */
export interface ProvenBody {
  /** {@link BODY_FORMAT} of the build that derived it: a build that derives bodies differently ignores older ones. */
  format: number;
  roots: string;
  quorums: VerifiedQuorum[];
  nodes?: NodeAddress[];
}
/** Bodies kept in a snapshot: honest lists at nearby tips share at most a few sets of roots. */
const KEEP_BODIES = 4;
/** Raise when what a body holds, or how it is derived from a list, changes. */
export const BODY_FORMAT = 1;

/** Stored bodies this build can use; anything else is dropped, at the cost of one list read in full. */
function storedBodies(network: ChainNetwork, value: unknown): [string, Pick<ProvenList, 'quorums' | 'nodes'>][] {
  if (!Array.isArray(value)) return [];
  const isQuorum = (q: unknown): q is VerifiedQuorum => {
    const quorum = q as Partial<VerifiedQuorum> | null;
    return typeof quorum === 'object' && quorum !== null && Number.isInteger(quorum.llmqType) && Number.isInteger(quorum.validMembers) && typeof quorum.quorumHash === 'string' && typeof quorum.publicKey === 'string';
  };
  return value.flatMap((item: unknown) => {
    const body = item as Partial<ProvenBody> | null;
    if (typeof body !== 'object' || body === null || body.format !== BODY_FORMAT || typeof body.roots !== 'string') return [];
    if (!Array.isArray(body.quorums) || !body.quorums.every(isQuorum)) return [];
    if (body.nodes !== undefined && !(Array.isArray(body.nodes) && body.nodes.every((node) => typeof node === 'string'))) return [];
    const quorums = body.quorums.filter((q) => q.llmqType === PLATFORM_LLMQ[network]);
    return [[body.roots, { quorums, ...(body.nodes ? { nodes: body.nodes } : {}) }]];
  });
}

interface ProvenList {
  node: NodeAddress;
  height: number;
  blockHash: string;
  quorums: VerifiedQuorum[];
  nodes?: NodeAddress[];
}

interface Tip {
  node: NodeAddress;
  height: number;
  /** From the bundled seeds, not the stored list. */
  seed: boolean;
}

const quorumId = (q: VerifiedQuorum): string => `${q.llmqType}:${q.quorumHash}:${q.publicKey}`;

/** How many proven nodes a sync keeps as learned seeds. */
export const LEARNED_SEEDS = 48;

/**
 * Learned seeds for the next sync, from the nodes a list just proved: those of `previous` it still
 * holds, then others at random. Seeds that stay in the list stay seeds, so the set changes slowly.
 */
export function learnSeeds(previous: readonly NodeAddress[], proven: readonly NodeAddress[], random: () => number = Math.random): NodeAddress[] {
  const holds = new Set(proven);
  const kept = [...new Set(previous.filter((node) => holds.has(node)))];
  return [...kept, ...shuffle(proven.filter((node) => !kept.includes(node)), random)].slice(0, LEARNED_SEEDS);
}

/**
 * The order nodes are asked in: each round of `ASK` holds `SEEDS_PER_ROUND` seeds, one bundled and one
 * learned when there are both, and the rest from the stored list, so a stale or captured stored list
 * cannot lock a browser out, and neither can bundled seeds that have gone away. No node is asked twice.
 */
export function nodeOrder(options: Pick<SyncOptions, 'seeds' | 'learnedSeeds' | 'random'>, previous: Pick<ChainSnapshot, 'nodes'> | undefined): NodeAddress[] {
  const bundled = shuffle(options.seeds, options.random);
  const learned = shuffle(options.learnedSeeds ?? [], options.random);
  const stored = previous && previous.nodes.length >= 8 ? shuffle(previous.nodes, options.random) : [];
  const used = new Set<NodeAddress>();
  const take = (from: NodeAddress[]): NodeAddress[] => {
    while (from.length > 0) {
      const node = from.shift() as NodeAddress;
      if (!used.has(node)) {
        used.add(node);
        return [node];
      }
    }
    return [];
  };
  const seedsLeft = (): boolean => bundled.length > 0 || learned.length > 0;
  const out: NodeAddress[] = [];
  while (seedsLeft() || stored.length > 0) {
    const round: NodeAddress[] = [];
    while (round.length < SEEDS_PER_ROUND && seedsLeft()) round.push(...take(bundled), ...take(learned));
    while (round.length < ASK && stored.length > 0) round.push(...take(stored));
    // With no stored list left, the round is all seeds, still alternating.
    while (round.length < ASK && seedsLeft()) round.push(...take(bundled), ...take(learned));
    out.push(...round);
  }
  return out;
}

/**
 * Keeps what every list holds, given at least `CORROBORATING_LISTS` of them. Unanimity: one honest
 * list among them, such as the seed's, is enough to keep a forged quorum key out. Honest lists from
 * nearby tips differ by at most a rotated quorum, so they still share almost all keys.
 */
export function agreed<T>(lists: T[][], id: (item: T) => string): T[] {
  if (lists.length < CORROBORATING_LISTS) return [];
  const counts = new Map<string, number>();
  for (const list of lists) for (const key of new Set(list.map(id))) counts.set(key, (counts.get(key) ?? 0) + 1);
  const seen = new Set<string>();
  return lists.flat().filter((item) => {
    const key = id(item);
    if (counts.get(key) !== lists.length || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * One attempt from `start`. Nodes are untrusted:
 * - a node is asked for headers only up to the height it claims (its reported tip, or the block of a
 *   list it sent), is moved to the back after a timeout or a short answer, and is dropped only for
 *   data that breaks the rules, so one node can neither get honest ones dropped nor stall the sync;
 * - lists come from up to `LISTS_ASKED` nodes picked at random, not by the tip they claim, and a
 *   quorum key or node is used only if a majority of the proven lists hold it;
 * - the chain is stored `STORED_DEPTH` blocks below the tip.
 * Throws a `LinkError` if the nodes' headers do not follow `start`: the stored chain is stranded.
 */
async function syncFrom(options: SyncOptions, start: ChainState, previous: ChainSnapshot | undefined): Promise<ChainSnapshot> {
  const dapi = options.dapi ?? { bestBlockHeight, blockHeaders, masternodeListDiff };
  const progress = options.onProgress ?? (() => undefined);
  const pool = nodeOrder(options, previous);
  const seeds = new Set([...options.seeds, ...(options.learnedSeeds ?? [])]);
  if (pool.length < CORROBORATING_LISTS) throw new ChainError('not enough nodes to ask');
  let state = start;
  const recent = new Recent(state);
  const tips: Tip[] = [];
  const invalid = new Set<string>();
  const listed = new Set<string>();
  const lists: ProvenList[] = [];
  /** What lists read in full proved, by the roots their coinbase commits to. */
  const bodies = new Map(storedBodies(options.network, previous?.bodies));
  /** Moves a body to the end, so the ones used last are kept. */
  const touch = (roots: string, body: Pick<ProvenList, 'quorums' | 'nodes'>): void => {
    bodies.delete(roots);
    bodies.set(roots, body);
  };
  const errors: string[] = [];
  let unlinked = 0;
  /** A seed's headers or list did not fit the chain the other nodes served: someone is on another branch. */
  let seedConflict = false;
  /** A seed's list request or proof failed and no other seed of its round was left to ask. */
  let seedLost = false;
  const usable = (): Tip[] => tips.filter((tip) => !invalid.has(tip.node));
  const demote = (tip: Tip): void => {
    tips.splice(tips.indexOf(tip), 1);
    tips.push(tip);
  };

  /** Extends the verified chain toward `target` as far as nodes that claim those heights serve valid headers. */
  /**
   * Asks `HEADER_RACE` of `candidates` for the same headers at once and takes the first answer that
   * verifies; the others are cancelled. A node that fails or answers short is moved back and the next
   * candidate asked in its place, one whose headers break the rules is dropped, and while none has
   * answered another candidate joins every `HEADER_HEDGE_MS`, up to `HEADER_RACE_MAX` at once. True
   * if the chain was extended.
   */
  const race = (candidates: Tip[], from: number, to: number): Promise<boolean> =>
    new Promise((done) => {
      const cancel = new AbortController();
      const raceOptions: DapiOptions = { ...options, signal: options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal };
      let next = 0;
      let running = 0;
      let settled = false;
      let checking = Promise.resolve();
      const end = (extended: boolean): void => {
        if (settled) return;
        settled = true;
        clearInterval(hedge);
        cancel.abort();
        done(extended);
      };
      const accept = (tip: Tip, raws: Uint8Array[]): void => {
        if (settled) return;
        if (raws.length !== to - from + 1) return demote(tip);
        try {
          const result = extend(state, raws);
          state = result.state;
          recent.add(result.headers, state.height);
          end(true);
        } catch (error) {
          invalid.add(tip.node);
          if (error instanceof LinkError && from === start.height + 1) unlinked++;
          // Past the stored chain's start, a seed whose headers do not link is on another branch than
          // the nodes that served the chain so far. At the start it is the stored chain that is stale.
          if (error instanceof LinkError && tip.seed && from !== start.height + 1) seedConflict = true;
          progress(`${tip.node} sent invalid headers: ${(error as Error).message}`);
        }
      };
      const launch = (): void => {
        if (settled) return;
        const tip = candidates[next++];
        if (!tip) {
          if (running === 0) end(false);
          return;
        }
        running++;
        Promise.resolve()
          .then(() => dapi.blockHeaders(tip.node, from, to - from + 1, raceOptions))
          .then(
            (raws) => (checking = checking.then(() => accept(tip, raws)).catch(() => undefined)),
            () => {
              if (!settled) demote(tip);
            },
          )
          .finally(() => {
            running--;
            launch();
          });
      };
      const hedge = setInterval(() => {
        if (running < HEADER_RACE_MAX) launch();
      }, HEADER_HEDGE_MS);
      for (let i = 0; i < HEADER_RACE; i++) launch();
    });

  /** Extends the verified chain toward `target` as far as nodes that claim those heights serve valid headers. */
  const extendTo = async (target: number): Promise<void> => {
    while (state.height < target) {
      const from = state.height + 1;
      const to = Math.min(state.height + RANGE, target);
      progress(`Verifying block headers ${from}–${to}`);
      if (!(await race(usable().filter((candidate) => candidate.height >= to), from, to))) return;
    }
  };
  /** Extensions run one at a time, in the order asked: lists are fetched while the headers stream. */
  let extending = Promise.resolve();
  const extendInTurn = (target: number): Promise<void> => (extending = extending.catch(() => undefined).then(() => extendTo(target)));

  const seedListed = (): boolean => lists.some((list) => seeds.has(list.node));
  let cancelled: NodeAddress[] = [];
  for (let round = 0; round < ROUNDS && (lists.length < CORROBORATING_LISTS || (seedLost && !seedListed())); round++) {
    const asked = [...cancelled, ...pool.slice(round * ASK, (round + 1) * ASK)];
    if (asked.length > 0) {
      progress(`Asking ${asked.length} nodes for the chain tip`);
      const answered = await firstTips(asked, seeds, dapi, options);
      tips.push(...answered.tips);
      cancelled = answered.cancelled;
    } else if (!usable().some((tip) => !listed.has(tip.node))) break;
    if (tips.length === 0) continue;
    const headers = extendInTurn(Math.max(...usable().map((tip) => tip.height), state.height));

    progress('Proving the masternode lists and quorum keys');
    // One list comes from a seed, the rest from nodes picked at random, not by speed, plus a spare.
    // The round ends once enough lists check out and the seed's has arrived: a slow node does not
    // hold the sync (its request is cancelled), and fast nodes cannot leave the seed out.
    const fresh = shuffle(usable().filter((tip) => !listed.has(tip.node)), options.random);
    const seedTip = fresh.find((tip) => tip.seed);
    const picked = [...(seedTip ? [seedTip] : []), ...fresh.filter((tip) => tip !== seedTip)].slice(0, LISTS_ASKED - lists.length + SPARE_LISTS);
    let seedWaiting = seedTip !== undefined;
    let seedsPending = 0;
    const listing = new AbortController();
    const roundOptions: DapiOptions = { ...options, signal: options.signal ? AbortSignal.any([options.signal, listing.signal]) : listing.signal };
    /**
     * False if the list's proof is rejected; a list for a block the sync has no header for still counts as an answer.
     * A head alone counts as the list read in full whose roots its coinbase proves.
     */
    const check = async (tip: Tip, diff: MnListDiff | ListHead): Promise<boolean> => {
      let height: number;
      try {
        height = parseCoinbase(fromHex(diff.cbTx)).height;
      } catch (error) {
        invalid.add(tip.node);
        errors.push(`${tip.node}: ${(error as Error).message}`);
        return false;
      }
      // The node holds the list's block, which may be newer than the tip it reported a moment ago.
      tip.height = Math.max(tip.height, height);
      // The list is proven only against headers verified up to its block.
      await extendInTurn(height);
      if (invalid.has(tip.node)) {
        errors.push(`${tip.node}: sent invalid headers`);
        return false;
      }
      const header = recent.get(height);
      if (!header || toDisplay(header.hash) !== diff.blockHash.toLowerCase()) {
        // Another block at that height is a conflict; no header there only means the seed is behind
        // the headers this sync kept, and its list is dropped like any other.
        if (tip.seed && header) seedConflict = true;
        errors.push(`${tip.node}: its list's block ${diff.blockHash} is not at height ${height} of the verified chain`);
        return true;
      }
      try {
        if (!('mnList' in diff)) {
          const { roots } = verifyHead(diff, header.merkleRoot);
          const body = bodies.get(roots);
          if (!body) {
            errors.push(`${tip.node}: no list with the roots of its head was proven`);
            return false;
          }
          touch(roots, body);
          lists.push({ node: tip.node, height, blockHash: diff.blockHash.toLowerCase(), ...body });
          return true;
        }
        const list = verifyDiff(diff, header.merkleRoot);
        const body = { quorums: list.quorums.filter((q) => q.llmqType === PLATFORM_LLMQ[options.network]), ...(list.nodes ? { nodes: list.nodes } : {}) };
        // A list whose entries did not hash proves no nodes; one that did is not replaced by it.
        // The list just read replaces a stored body, unless that one proves nodes and this one does not.
        const known = bodies.get(list.roots);
        touch(list.roots, known?.nodes && !body.nodes ? known : body);
        lists.push({ node: tip.node, height, blockHash: list.blockHash, ...body });
        return true;
      } catch (error) {
        invalid.add(tip.node);
        errors.push(`${tip.node}: ${(error as Error).message}`);
        return false;
      }
    };
    await new Promise<void>((done) => {
      if (picked.length === 0) return done();
      let pending = 0;
      let finished = false;
      let graceOver = false;
      let seedTimer: ReturnType<typeof setTimeout> | undefined;
      /** Lists being read, by their roots: whether one has arrived, and the heads waiting for it. */
      const reading = new Map<string, { arrived: boolean; waiting: { tip: Tip; head: ListHead }[] }>();
      const hedges: ReturnType<typeof setTimeout>[] = [];
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(seedTimer);
        hedges.forEach(clearTimeout);
        done();
      };
      // Lists are checked one at a time, as they arrive: checking can extend the shared chain state.
      let checking = Promise.resolve();
      const settle = (): void => {
        if (finished) return;
        if (seedConflict || pending === 0 || (lists.length >= CORROBORATING_LISTS && (!seedWaiting || graceOver))) finish();
        // A seed that does not answer holds the round only so long; lists that arrived are checked first.
        else if (lists.length >= CORROBORATING_LISTS && !seedTimer)
          seedTimer = setTimeout(() => {
            graceOver = true;
            void checking.then(settle);
          }, SEED_LIST_GRACE_MS);
      };
      const arrive = (tip: Tip, work: () => Promise<boolean>): void => {
        checking = checking
          .then(() => (finished ? false : work()))
          .catch(() => false)
          .then((answered) => {
            pending--;
            if (finished) return;
            if (tip.seed) {
              seedsPending--;
              if (answered) seedWaiting = false;
            }
            // A seed that failed has not answered: another seed of the round is asked instead, until the
            // grace ends. With none, the lists are still checked, for a later round's seed to corroborate.
            if (seedWaiting && seedsPending === 0) {
              const next = graceOver ? undefined : usable().find((candidate) => candidate.seed && !listed.has(candidate.node));
              if (next) ask(next);
              else {
                seedLost = true;
                seedWaiting = false;
              }
            }
            settle();
          });
      };
      // One node reads the list for each set of roots; the others stop after the head, whose coinbase
      // proves the same roots, and count once that list is proven. If it is not, one of them reads its own.
      const read = (tip: Tip, roots?: string): void => {
        const wantList = (head: ListHead): boolean => {
          try {
            roots = listRoots(parseCoinbase(fromHex(head.cbTx)));
          } catch {
            return true;
          }
          if (bodies.get(roots)?.nodes || reading.has(roots)) return false;
          reading.set(roots, { waiting: [], arrived: false });
          return true;
        };
        const settleRoots = (): void => {
          const entry = roots === undefined ? undefined : reading.get(roots);
          if (roots === undefined || !entry || finished) return;
          // A list whose entries did not hash proves only quorums: a waiting node reads its own for the nodes.
          if (bodies.get(roots)?.nodes) {
            reading.delete(roots);
            for (const parked of entry.waiting) arrive(parked.tip, () => check(parked.tip, parked.head));
            return;
          }
          const next = entry.waiting.shift();
          if (!next) return void reading.delete(roots);
          entry.arrived = false;
          read(next.tip, roots);
          if (entry.waiting.length > 0) hedge(roots);
        };
        dapi.masternodeListDiff(tip.node, roots === undefined ? { ...roundOptions, wantList } : roundOptions).then(
          (diff) => {
            if ('mnList' in diff) {
              const entry = roots === undefined ? undefined : reading.get(roots);
              if (entry) entry.arrived = true;
              return arrive(tip, () => check(tip, diff).finally(settleRoots));
            }
            const key = roots as string;
            const entry = reading.get(key);
            if (entry) {
              entry.waiting.push({ tip, head: diff });
              if (entry.waiting.length === 1) hedge(key);
            } else if (bodies.get(key)?.nodes) arrive(tip, () => check(tip, diff));
            else if (!finished) {
              // The list it waited for failed before this head came back: it reads its own.
              reading.set(key, { waiting: [], arrived: false });
              read(tip, key);
            }
          },
          (error: unknown) =>
            arrive(tip, async () => {
              demote(tip);
              errors.push(`${tip.node}: ${(error as Error).message}`);
              settleRoots();
              return false;
            }),
        );
      };
      /** While the list with these roots is still arriving, one more waiting node reads its own every `LIST_HEDGE_MS`. */
      const hedge = (key: string): void => {
        hedges.push(
          setTimeout(() => {
            const entry = reading.get(key);
            if (finished || !entry || entry.arrived) return;
            const next = entry.waiting.shift();
            if (next) read(next.tip, key);
            if (entry.waiting.length > 0) hedge(key);
          }, LIST_HEDGE_MS),
        );
      };
      const ask = (tip: Tip): void => {
        listed.add(tip.node);
        pending++;
        if (tip.seed) seedsPending++;
        read(tip);
      };
      picked.forEach(ask);
    });
    listing.abort();
    await headers;
    // The seed's list is what keeps fast nodes from deciding the keys alone. If it does not fit the
    // chain they served, nothing is proven this time; the stored keys stay in use.
    if (seedConflict) throw new ChainError(`a bundled seed is on another branch than the nodes that answered first: ${errors.join('; ')}`);
  }
  if (lists.length < CORROBORATING_LISTS) {
    const message = `${lists.length} of the ${CORROBORATING_LISTS} masternode lists needed checked out${errors.length ? `: ${errors.join('; ')}` : ''}`;
    throw state.height === start.height && unlinked >= CORROBORATING_LISTS ? new LinkError(message) : new ChainError(message);
  }
  if (seedLost && !seedListed()) throw new ChainError(`no bundled seed sent its masternode list: ${errors.join('; ')}`);

  const quorums = agreed(lists.map((list) => list.quorums), quorumId);
  if (quorums.length === 0) throw new ChainError('the masternode lists share no Platform quorum');
  const oldest = lists.reduce((low, list) => (list.height < low.height ? list : low));
  const current = new Set(quorums.map((q) => q.quorumHash));
  // A key proven at or below the stored chain this sync followed is on it. One proven above it is
  // kept only if its block is still in the chain this sync verified: a reorg may have replaced it.
  const resumed = previous !== undefined && previous.chain.headers.at(-1) === serializeState(start).headers.at(-1);
  const onChain = (q: StoredQuorum): boolean => {
    if (resumed && q.provenAt <= start.height) return true;
    const header = recent.get(q.provenAt);
    return header !== undefined && toDisplay(header.hash) === q.provenBlockHash;
  };
  const kept = (previous?.quorums ?? []).filter((q) => !current.has(q.quorumHash) && onChain(q));
  const nodeLists = lists.flatMap((list) => (list.nodes && list.nodes.length > 0 ? [list.nodes] : []));
  const nodes = nodeLists.length >= CORROBORATING_LISTS ? agreed(nodeLists, (node) => node) : [];
  const stored = state.height - STORED_DEPTH > start.height ? recent.stateAt(options.network, state.height - STORED_DEPTH) : undefined;
  return {
    version: SNAPSHOT_VERSION,
    network: options.network,
    chain: serializeState(stored ?? start),
    listHeight: oldest.height,
    listBlockHash: oldest.blockHash,
    quorums: [...quorums.map((q) => ({ ...q, provenAt: oldest.height, provenBlockHash: oldest.blockHash })), ...kept].slice(0, KEEP_QUORUMS),
    nodes: nodes.length >= 8 ? nodes : previous && previous.nodes.length > 0 ? previous.nodes : [...seeds],
    learnedSeeds: nodes.length >= 8 ? learnSeeds(options.learnedSeeds ?? [], nodes, options.random) : [...(options.learnedSeeds ?? [])],
    bodies: [...bodies].slice(-KEEP_BODIES).map(([roots, body]) => ({ format: BODY_FORMAT, roots, ...body })),
    syncedAt: Date.now(),
  };
}

/**
 * Brings the verified chain to the tip nodes report, and proves the Platform quorums and the
 * masternode list at blocks of that chain. Starts from the previous snapshot's chain, and from the
 * bundled checkpoint only if nodes' headers do not follow it (it was on a branch the network left).
 */
export async function syncChain(options: SyncOptions): Promise<ChainSnapshot> {
  const previous = options.previous?.network === options.network ? options.previous : undefined;
  const fromCheckpoint = (from: ChainSnapshot | undefined): Promise<ChainSnapshot> => syncFrom(options, stateOf(options.network, options.checkpoint), from);
  if (!previous || previous.chain.height <= options.checkpoint.height) return fromCheckpoint(previous);
  try {
    return await syncFrom(options, stateOf(options.network, previous.chain), previous);
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    options.onProgress?.(`Starting again from the checkpoint: ${error.message}`);
    // What the stranded chain proved belongs to a branch the network left: its keys and nodes go too.
    return fromCheckpoint(undefined);
  }
}
