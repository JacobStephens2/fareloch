import { barcodeNumbers } from './barcode.ts';
import { ByteReader } from './bytes.ts';
import { FOODS_PER_BLOCK, readFood } from './food-block.ts';
import { inflate } from './inflate.ts';
import { PLAIN_TIERS } from './ranking.ts';
import { compareMatches, type Match, type QueryWord, type Tiers, WordIndex } from './word-index.ts';
import { parseQuery, spellingList, type SpellingList } from './query.ts';
import type { PackFood, PackManifest, Section } from './types.ts';

/** Gets bytes of one pack file from memory, this device or the network. */
export interface FileSource {
  /** Bytes from start up to end; a file read whole is checked against the manifest. */
  read(file: number, start: number, end: number): Promise<Uint8Array>;
  readonly local: boolean;
}

/** Byte positions of the compressed blocks in one part of the pack. */
class BlockDirectory {
  private readonly starts: Float64Array;
  private readonly fileEnds: number[];
  private readonly files: number[];
  private readonly source: FileSource;
  private readonly dictionary?: Uint8Array;

  constructor(manifest: PackManifest, section: Section, lengths: number[], source: FileSource, dictionary?: Uint8Array) {
    this.source = source;
    this.dictionary = dictionary;
    this.files = manifest.sections[section];
    let end = 0;
    this.fileEnds = this.files.map(file => end += manifest.files[file].bytes);
    this.starts = new Float64Array(lengths.length + 1);
    lengths.forEach((length, i) => { this.starts[i + 1] = this.starts[i] + length; });
    if (this.starts[lengths.length] !== end) throw new Error('Food pack directory does not match its files');
  }

  get length(): number {
    return this.starts.length - 1;
  }

  /** Neighbouring blocks travel in one read. */
  async read(blocks: number[]): Promise<Uint8Array[]> {
    const sorted = [...new Set(blocks)].sort((a, b) => a - b);
    const found = new Map<number, Uint8Array>();
    const reads: Promise<void>[] = [];
    for (let i = 0; i < sorted.length;) {
      const file = this.fileOf(sorted[i]);
      const base = file ? this.fileEnds[file - 1] : 0;
      let last = i;
      while (last + 1 < sorted.length && this.fileOf(sorted[last + 1]) === file &&
        this.starts[sorted[last + 1]] - this.starts[sorted[last] + 1] <= 2048) last++;
      const group = sorted.slice(i, last + 1);
      const start = this.starts[group[0]] - base;
      const end = this.starts[group[group.length - 1] + 1] - base;
      reads.push(this.source.read(this.files[file], start, end).then(bytes => {
        for (const block of group) {
          const at = this.starts[block] - base - start;
          found.set(block, unpack(bytes.subarray(at, at + this.starts[block + 1] - this.starts[block]), this.dictionary));
        }
      }));
      i = last + 1;
    }
    await Promise.all(reads);
    return blocks.map(block => found.get(block)!);
  }

  private fileOf(block: number): number {
    const start = this.starts[block];
    let low = 0;
    let high = this.fileEnds.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.fileEnds[middle] > start) high = middle;
      else low = middle + 1;
    }
    return low;
  }
}

/** Every compressed piece starts with its unpacked size. */
export function unpack(bytes: Uint8Array, dictionary?: Uint8Array): Uint8Array {
  const reader = new ByteReader(bytes);
  const size = reader.varint();
  if (size > 1 << 27) throw new Error('Food pack block is damaged');
  return inflate(bytes.subarray(reader.pos), size, dictionary);
}

interface Boot {
  headFoods: number;
  dictionary: Uint8Array;
  head: WordIndex;
  headFoodBlocks: BlockDirectory;
  prefixes: Map<string, number>;
  prefixBlocks: BlockDirectory;
}

interface Tail {
  index: WordIndex;
  foodBlocks: BlockDirectory;
}

const CODES_PER_BLOCK = 1024;
/** Foods listed in advance for a short or very common start of a word. */
const RANKED_PER_PREFIX = 48;
const FOOD_BLOCK_CACHE = 192;
/** Matches gathered before duplicates and the limit are applied. */
const SPARE_MATCHES = 4;
/** Before the download, this many popular foods save fetching the tail. */
const ENOUGH_ONLINE = 10;
const RARE_WORD = 40;
/** With this many head postings to read, a query that popular foods already answer skips the tail. */
const BROAD_QUERY = 15_000;

/** Search and barcode lookup over one version of the pack, wherever its files are. */
export class PackReader {
  readonly manifest: PackManifest;
  private readonly source: FileSource;
  private readonly once = new Map<string, Promise<unknown>>();
  private readonly foodBlocks = new Map<number, Promise<Uint8Array>>();
  private tiers: Tiers = { starts: [0], bonuses: [0] };

  constructor(manifest: PackManifest, source: FileSource) {
    this.manifest = manifest;
    this.source = source;
  }

  /** A failed load is forgotten, so the next query tries again. */
  private load<T>(key: string, make: () => Promise<T>): Promise<T> {
    let pending = this.once.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = make();
      this.once.set(key, pending);
      pending.catch(() => this.once.delete(key));
    }
    return pending;
  }

  private async wholeSection(section: Section): Promise<ByteReader> {
    const [file] = this.manifest.sections[section];
    return new ByteReader(unpack(await this.source.read(file, 0, this.manifest.files[file].bytes)));
  }

  private boot(): Promise<Boot> {
    return this.load('boot', async () => {
      const reader = await this.wholeSection('boot');
      const headFoods = reader.varint();
      const tierCount = reader.varint();
      const starts: number[] = [];
      const bonuses: number[] = [];
      for (let i = 0; i < tierCount; i++) {
        starts.push(reader.varint());
        bonuses.push(reader.varint() - 100);
      }
      this.tiers = { starts, bonuses };
      const dictionary = reader.slice(reader.varint()).slice();
      const firstWords = reader.words(reader.varint());
      const indexBlocks = new BlockDirectory(this.manifest, 'headIndex', numbers(reader), this.source);
      const headFoodBlocks = new BlockDirectory(this.manifest, 'headDocs', numbers(reader), this.source, dictionary);
      const prefixes = new Map(reader.words(reader.varint()).map((prefix, i) => [prefix, i]));
      const prefixBlocks = new BlockDirectory(this.manifest, 'prefixes', numbers(reader), this.source);
      const head = new WordIndex({ firstWords, firstDoc: 0, foods: headFoods, tiers: this.tiers, read: blocks => indexBlocks.read(blocks) });
      return { headFoods, dictionary, head, headFoodBlocks, prefixes, prefixBlocks };
    });
  }

  private tail(): Promise<Tail> {
    return this.load('tail', async () => {
      const [boot, reader] = await Promise.all([this.boot(), this.wholeSection('tailBoot')]);
      const firstWords = reader.words(reader.varint());
      const indexBlocks = new BlockDirectory(this.manifest, 'tailIndex', numbers(reader), this.source);
      const foodBlocks = new BlockDirectory(this.manifest, 'tailDocs', numbers(reader), this.source, boot.dictionary);
      const index = new WordIndex({
        firstWords, firstDoc: boot.headFoods, foods: this.manifest.foods - boot.headFoods, tiers: this.tiers,
        read: blocks => indexBlocks.read(blocks),
      });
      return { index, foodBlocks };
    });
  }

  private vocabulary(): Promise<SpellingList> {
    return this.load('vocabulary', async () => {
      const reader = await this.wholeSection('vocabulary');
      const words = reader.words(reader.varint());
      return spellingList(words, reader.slice(words.length));
    });
  }

  async search(text: string, limit = 20): Promise<PackFood[]> {
    const query = parseQuery(text);
    if (!query.words.length || limit < 1) return [];
    const boot = await this.boot();
    const matches = await this.rank(query, boot, limit + SPARE_MATCHES);
    const foods = await this.foods(mix(matches, this.tiers.starts[PLAIN_TIERS] ?? 0).slice(0, limit + SPARE_MATCHES));
    return distinct(foods).slice(0, limit);
  }

  private async rank(query: ReturnType<typeof parseQuery>, boot: Boot, limit: number): Promise<Match[]> {
    const only = query.words.length === 1 ? query.typed[0] : '';
    const ranked = boot.prefixes.get(only);
    if (ranked !== undefined && limit <= RANKED_PER_PREFIX) {
      const [bytes] = await boot.prefixBlocks.read([ranked]);
      return numbers(new ByteReader(bytes)).slice(0, limit).map((doc, i) => ({ doc, score: -i }));
    }
    // One letter after other words would fetch a large share of the index for little gain.
    if (!this.source.local && query.words.length > 1 && query.typed[query.typed.length - 1].length === 1) {
      query = { ...query, words: query.words.slice(0, -1), typed: query.typed.slice(0, -1) };
    }
    const enough = Math.min(limit, 3);
    const strict = await this.match(query.words, boot, limit);
    // Before the download, the word list is fetched only for a word so rare that it may be a slip.
    const rare = strict.sizes.some((size, i) => size < RARE_WORD && query.typed[i].length > 3);
    const spelling = strict.matches.length < enough || this.source.local || rare ? await this.vocabulary() : null;
    if (!spelling) return strict.matches;

    let matches = strict.matches;
    for (const { words, instead } of query.corrections(spelling, strict.sizes, strict.matches.length >= enough)) {
      const more = await this.match(words, boot, limit);
      matches = instead ? more.matches : merge(matches, more.matches, limit);
      if (matches.length >= enough) break;
    }
    if (!matches.length && query.words.length > 2) {
      for (const words of query.withoutOne(strict.sizes)) {
        matches = (await this.match(words, boot, limit)).matches;
        if (matches.length) break;
      }
    }
    return matches;
  }

  private async match(words: QueryWord[], boot: Boot, limit: number): Promise<{ matches: Match[]; sizes: number[] }> {
    const inHead = await boot.head.prepare(words);
    const head = boot.head.match(inHead, limit);
    const sizes = inHead.map(word => word.size);
    if (head.total >= (this.source.local ? limit * 3 : ENOUGH_ONLINE) && (!this.source.local || sizes.reduce((a, b) => a + b, 0) > BROAD_QUERY)) {
      return { matches: head.matches, sizes };
    }
    const { index } = await this.tail();
    const inTail = await index.prepare(words);
    const tail = index.match(inTail, limit);
    return { matches: merge(head.matches, tail.matches, limit), sizes: sizes.map((size, i) => size + inTail[i].size) };
  }

  private async foods(docs: number[]): Promise<PackFood[]> {
    const { headFoods, headFoodBlocks } = await this.boot();
    const headBlocks = headFoodBlocks.length;
    const place = (doc: number) => doc < headFoods
      ? [Math.floor(doc / FOODS_PER_BLOCK), doc % FOODS_PER_BLOCK]
      : [headBlocks + Math.floor((doc - headFoods) / FOODS_PER_BLOCK), (doc - headFoods) % FOODS_PER_BLOCK];
    const places = docs.map(place);
    const missing = [...new Set(places.map(([block]) => block))].filter(block => !this.foodBlocks.has(block));
    const fetch = (blocks: number[], read: (blocks: number[]) => Promise<Uint8Array[]>) => {
      if (!blocks.length) return;
      const parts = read(blocks);
      blocks.forEach((block, i) => {
        const pending = parts.then(all => all[i]);
        this.foodBlocks.set(block, pending);
        pending.catch(() => this.foodBlocks.delete(block));
      });
    };
    fetch(missing.filter(block => block < headBlocks), blocks => headFoodBlocks.read(blocks));
    const inTail = missing.filter(block => block >= headBlocks);
    if (inTail.length) {
      const { foodBlocks } = await this.tail();
      fetch(inTail, blocks => foodBlocks.read(blocks.map(block => block - headBlocks)));
    }
    const foods = await Promise.all(places.map(async ([block, at]) => {
      const pending = this.foodBlocks.get(block)!;
      this.foodBlocks.delete(block);
      this.foodBlocks.set(block, pending);
      return readFood(await pending, at);
    }));
    while (this.foodBlocks.size > FOOD_BLOCK_CACHE) this.foodBlocks.delete(this.foodBlocks.keys().next().value!);
    return foods;
  }

  async barcode(input: string): Promise<PackFood | null> {
    const wanted = barcodeNumbers(input);
    if (!wanted.length) return null;
    const { firstCodes, blocks } = await this.load('codeBoot', async () => {
      const reader = await this.wholeSection('codeBoot');
      const count = reader.varint();
      const codes: number[] = [];
      let code = 0;
      for (let i = 0; i < count; i++) codes.push(code += reader.varint());
      return { firstCodes: codes, blocks: new BlockDirectory(this.manifest, 'codes', numbers(reader), this.source) };
    });
    for (const code of wanted) {
      let block = firstCodes.length - 1;
      while (block >= 0 && firstCodes[block] > code) block--;
      if (block < 0) continue;
      const [bytes] = await blocks.read([block]);
      const doc = findCode(bytes, code);
      if (doc !== null) return (await this.foods([doc]))[0];
    }
    return null;
  }

  /** Unpacks what every search needs, so the first keystroke does not wait for it. */
  async warm(pause: () => Promise<void>): Promise<void> {
    const boot = await this.boot();
    await this.vocabulary();
    const tail = await this.tail();
    for (const index of [boot.head, tail.index]) {
      for (let block = 0; block < index.blockCount; block += 4) {
        await index.load(Array.from({ length: Math.min(4, index.blockCount - block) }, (_, i) => block + i));
        await pause();
      }
    }
    for (const file of this.manifest.sections.headDocs) {
      await this.source.read(file, 0, 0);
      await pause();
    }
    // The first run of any code is its slowest; better here than under someone's finger.
    for (const query of ['c', 'chicken br', 'oat milk van', 'choclate']) {
      await this.search(query);
      await pause();
    }
  }

  /** The best popular foods for a prefix, for the builder to store. */
  async rankPrefix(prefix: string, limit = RANKED_PER_PREFIX): Promise<number[]> {
    const boot = await this.boot();
    const prepared = await boot.head.prepare(parseQuery(prefix).words);
    return mix(boot.head.match(prepared, limit).matches, this.tiers.starts[PLAIN_TIERS] ?? 0).slice(0, limit);
  }
}

export { CODES_PER_BLOCK, RANKED_PER_PREFIX };

/** Layout: first food of each tier, code gaps, then a tier per code. Within a tier, foods follow code order. */
function findCode(bytes: Uint8Array, wanted: number): number | null {
  const reader = new ByteReader(bytes);
  const count = reader.varint();
  const next = numbers(reader);
  let code = 0;
  let at = -1;
  for (let i = 0; i < count; i++) {
    code += reader.varint();
    if (code === wanted && at < 0) at = i;
  }
  if (at < 0) return null;
  const tiers = reader.slice(count);
  const tier = tiers[at];
  let doc = next[tier];
  for (let i = 0; i < at; i++) if (tiers[i] === tier) doc++;
  return doc;
}

function numbers(reader: ByteReader): number[] {
  const list: number[] = new Array(reader.varint());
  for (let i = 0; i < list.length; i++) list[i] = reader.varint();
  return list;
}

function merge(a: Match[], b: Match[], limit: number): Match[] {
  const seen = new Map<number, Match>();
  for (const match of [...a, ...b]) {
    const other = seen.get(match.doc);
    if (!other || other.score < match.score) seen.set(match.doc, match);
  }
  return [...seen.values()].sort(compareMatches).slice(0, limit * 2);
}

/**
 * After two ordinary foods in a row, lets in a product that matches nearly as well: "greek yogurt" should show
 * USDA's plain yogurt and also the tub in the fridge.
 */
function mix(matches: Match[], firstProduct: number): number[] {
  const ordinary = matches.filter(match => match.doc < firstProduct);
  const products = matches.filter(match => match.doc >= firstProduct);
  const mixed: number[] = [];
  let run = 0;
  while (ordinary.length && products.length) {
    const lead = ordinary[0].score - products[0].score;
    const product = lead < 0 || (run >= 2 && lead <= 30);
    run = product ? 0 : run + 1;
    mixed.push((product ? products : ordinary).shift()!.doc);
  }
  return [...mixed, ...ordinary.map(match => match.doc), ...products.map(match => match.doc)];
}

function distinct(foods: PackFood[]): PackFood[] {
  const seen = new Set<string>();
  return foods.filter(food => {
    const key = `${food.name}\n${food.brand ?? ''}`.toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}
