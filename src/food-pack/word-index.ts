import { ByteReader } from './bytes.ts';
import { FLAG, HIT, PLACE, PLAIN_TIERS, scoreHit } from './ranking.ts';

/** One acceptable form of a query word. Cost counts how far it is from what was typed. */
export interface Alternative {
  word: string;
  prefix: boolean;
  cost: number;
}
export type QueryWord = Alternative[];

export interface Match {
  doc: number;
  score: number;
}

export interface Tiers {
  /** First food of each tier, ascending. Foods are numbered best tier first. */
  starts: number[];
  bonuses: number[];
}

interface IndexBlock {
  words: string[];
  counts: Uint32Array;
  docStarts: Uint32Array;
  flagStarts: Uint32Array;
  bytes: Uint8Array;
}

/** Layout: count, words, a count and byte length per word, food gaps, then one flag byte per food. */
export function parseIndexBlock(bytes: Uint8Array): IndexBlock {
  const reader = new ByteReader(bytes);
  const count = reader.varint();
  const words = reader.words(count);
  const counts = new Uint32Array(count);
  const docStarts = new Uint32Array(count);
  const flagStarts = new Uint32Array(count);
  let docs = 0;
  let flags = 0;
  for (let i = 0; i < count; i++) {
    counts[i] = reader.varint();
    docStarts[i] = docs;
    flagStarts[i] = flags;
    docs += reader.varint();
    flags += counts[i];
  }
  for (let i = 0; i < count; i++) {
    docStarts[i] += reader.pos;
    flagStarts[i] += reader.pos + docs;
  }
  if (reader.pos + docs + flags !== bytes.length) throw new Error('Food pack index block is damaged');
  return { words, counts, docStarts, flagStarts, bytes };
}

export function firstAtLeast(words: string[], word: string): number {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (words[middle] < word) low = middle + 1;
    else high = middle;
  }
  return low;
}

interface PostingList {
  block: IndexBlock;
  at: number;
  cost: number;
}

/** The words of one run of foods: either the popular head or the long tail. */
export class WordIndex {
  private readonly blocks: (IndexBlock | undefined)[];
  private readonly stage: Uint8Array;
  private readonly hits: Uint32Array;
  private readonly firstWords: string[];
  private readonly firstDoc: number;
  private readonly tiers: Tiers;
  private readonly read: (blocks: number[]) => Promise<Uint8Array[]>;

  constructor(options: {
    firstWords: string[];
    firstDoc: number;
    foods: number;
    tiers: Tiers;
    read: (blocks: number[]) => Promise<Uint8Array[]>;
  }) {
    this.firstWords = options.firstWords;
    this.firstDoc = options.firstDoc;
    this.tiers = options.tiers;
    this.read = options.read;
    this.blocks = new Array(options.firstWords.length);
    this.stage = new Uint8Array(options.foods);
    this.hits = new Uint32Array(options.foods);
  }

  get blockCount(): number {
    return this.blocks.length;
  }

  private range({ word, prefix }: Alternative): [number, number] {
    const at = firstAtLeast(this.firstWords, word);
    const start = this.firstWords[at] === word ? at : at - 1;
    if (!prefix) return [Math.max(0, start), Math.max(0, start) + (this.blocks.length ? 1 : 0)];
    return [Math.max(0, start), firstAtLeast(this.firstWords, `${word}\uffff`)];
  }

  async load(needed: Iterable<number>): Promise<void> {
    const missing = [...new Set(needed)].filter(block => !this.blocks[block]);
    if (!missing.length) return;
    const parts = await this.read(missing);
    missing.forEach((block, i) => { this.blocks[block] ??= parseIndexBlock(parts[i]); });
  }

  /** Fetches what the words need, then says how many postings each one has here. */
  async prepare(query: QueryWord[]): Promise<{ lists: PostingList[]; size: number }[]> {
    const needed: number[] = [];
    for (const word of query) {
      for (const alternative of word) {
        const [start, end] = this.range(alternative);
        for (let block = start; block < end; block++) needed.push(block);
      }
    }
    await this.load(needed);
    return query.map(word => {
      const lists: PostingList[] = [];
      let size = 0;
      for (const alternative of word) {
        const [start, end] = this.range(alternative);
        for (let i = start; i < end; i++) {
          const block = this.blocks[i]!;
          for (let at = firstAtLeast(block.words, alternative.word); at < block.words.length; at++) {
            const found = block.words[at];
            if (alternative.prefix ? !found.startsWith(alternative.word) : found !== alternative.word) break;
            // Exact forms come first in a query word, and its first match wins, so repeats only cost time.
            lists.push({ block, at, cost: alternative.cost });
            size += block.counts[at];
          }
        }
      }
      return { lists, size };
    });
  }

  /**
   * The best foods holding every query word: up to `limit` ordinary foods and as many products, so neither kind
   * crowds out the other. Synchronous, so one keystroke cannot interleave with another.
   */
  match(prepared: { lists: PostingList[]; size: number }[], limit: number): { matches: Match[]; total: number } {
    if (!prepared.length || prepared.length > 15 || prepared.some(word => !word.size)) return { matches: [], total: 0 };
    const { stage, hits } = this;
    stage.fill(0);
    const order = [...prepared].sort((a, b) => a.size - b.size);
    const candidates = new Uint32Array(Math.min(order[0].size, stage.length));
    let candidateCount = 0;
    for (let step = 0; step < order.length; step++) {
      const next = step + 1;
      let reached = 0;
      for (const { block, at, cost } of order[step].lists) {
        const { bytes } = block;
        let pos = block.docStarts[at];
        let flagAt = block.flagStarts[at];
        const costHit = cost * HIT.cost;
        let doc = -1;
        for (let left = block.counts[at]; left > 0; left--) {
          let byte = bytes[pos++];
          let gap = byte & 127;
          for (let shift = 7; byte > 127; shift += 7) {
            byte = bytes[pos++];
            gap |= (byte & 127) << shift;
          }
          doc += gap + 1;
          const flags = bytes[flagAt++];
          const seen = stage[doc];
          if (seen === step) {
            const place = flags & FLAG.place;
            const hit = (place === PLACE.heading ? HIT.heading : place === PLACE.qualifying ? HIT.qualifying : place ? HIT.named : HIT.brand) + costHit;
            const ends = (flags & (FLAG.first | FLAG.last)) << 7;
            if (step === 0) {
              candidates[candidateCount++] = doc;
              hits[doc] = hit | ends | ((flags & FLAG.shape) << HIT.shapeShift);
            } else hits[doc] = (hits[doc] + hit) | ends;
            stage[doc] = next;
            reached++;
          }
        }
      }
      if (!reached) return { matches: [], total: 0 };
    }
    return this.best(candidates.subarray(0, candidateCount), order.length, limit);
  }

  private best(candidates: Uint32Array, wanted: number, limit: number): { matches: Match[]; total: number } {
    const { stage, hits, firstDoc } = this;
    const tierOf = this.tierLookup();
    const ordinary: Match[] = [];
    const products: Match[] = [];
    const firstProduct = this.tiers.starts[PLAIN_TIERS] ?? 0;
    let total = 0;
    for (let i = 0; i < candidates.length; i++) {
      const local = candidates[i];
      if (stage[local] !== wanted) continue;
      total++;
      const doc = local + firstDoc;
      const score = scoreHit(hits[local], tierOf(doc));
      const top = doc < firstProduct ? ordinary : products;
      if (top.length === limit && score < top[limit - 1].score) continue;
      insert(top, { doc, score }, limit);
    }
    return { matches: [...ordinary, ...products].sort(compareMatches), total };
  }

  private tierLookup(): (doc: number) => number {
    const { starts, bonuses } = this.tiers;
    return doc => {
      let tier = starts.length - 1;
      while (starts[tier] > doc) tier--;
      return bonuses[tier];
    };
  }
}

export function compareMatches(a: Match, b: Match): number {
  return b.score - a.score || a.doc - b.doc;
}

function insert(top: Match[], match: Match, limit: number): void {
  if (top.length === limit) {
    if (compareMatches(match, top[limit - 1]) >= 0) return;
    top.pop();
  }
  let at = top.length;
  while (at > 0 && compareMatches(match, top[at - 1]) < 0) at--;
  top.splice(at, 0, match);
}
