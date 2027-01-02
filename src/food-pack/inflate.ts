// Raw DEFLATE, synchronous and with a preset dictionary. DecompressionStream offers neither, and is missing before iOS 16.4.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Codes {
  table: Uint16Array; // symbol << 4 | code length
  bits: number;
}

const REVERSED = new Uint16Array(32768);
for (let i = 0; i < 32768; i++) {
  let x = i;
  let reversed = 0;
  for (let bit = 0; bit < 15; bit++) {
    reversed = (reversed << 1) | (x & 1);
    x >>= 1;
  }
  REVERSED[i] = reversed;
}

const codeCounts = new Uint16Array(16);
const nextCode = new Uint16Array(17);

function buildCodes(lengths: Uint8Array, start: number, end: number): Codes {
  codeCounts.fill(0);
  let bits = 1;
  for (let i = start; i < end; i++) {
    codeCounts[lengths[i]]++;
    if (lengths[i] > bits) bits = lengths[i];
  }
  codeCounts[0] = 0;
  let code = 0;
  for (let i = 1; i <= 15; i++) {
    code = (code + codeCounts[i - 1]) << 1;
    nextCode[i] = code;
  }
  const size = 1 << bits;
  const table = new Uint16Array(size);
  for (let i = start; i < end; i++) {
    const length = lengths[i];
    if (!length) continue;
    const entry = ((i - start) << 4) | length;
    const step = 1 << length;
    for (let at = REVERSED[nextCode[length]++] >> (15 - length); at < size; at += step) table[at] = entry;
  }
  return { table, bits };
}

const fixedLengths = new Uint8Array(320);
fixedLengths.fill(8, 0, 144);
fixedLengths.fill(9, 144, 256);
fixedLengths.fill(7, 256, 280);
fixedLengths.fill(8, 280, 288);
fixedLengths.fill(5, 288, 320);
const fixedLiterals = buildCodes(fixedLengths, 0, 288);
const fixedDistances = buildCodes(fixedLengths, 288, 320);
const lengthBuffer = new Uint8Array(320);

const NO_DICTIONARY = new Uint8Array(0);
/** Holds the dictionary, then the output, so the dictionary is copied once and not for every block. */
let scratch: Uint8Array = new Uint8Array(0);
let scratchDictionary: Uint8Array = NO_DICTIONARY;

/** Throws when the data is damaged or does not unpack to exactly `size` bytes. */
export function inflate(source: Uint8Array, size: number, dictionary: Uint8Array = NO_DICTIONARY): Uint8Array {
  const base = dictionary.length;
  const limit = base + size;
  let out: Uint8Array;
  if (base) {
    if (scratchDictionary !== dictionary || scratch.length < limit) {
      scratch = new Uint8Array(Math.max(limit, base + 32768));
      scratch.set(dictionary);
      scratchDictionary = dictionary;
    }
    out = scratch;
  } else out = new Uint8Array(size);
  const sourceEnd = source.length;
  let at = base;
  let pos = 0;
  let hold = 0;
  let held = 0;
  let final = false;

  const damaged = () => new Error('Food pack block is damaged');
  function take(count: number): number {
    while (held < count) {
      if (pos >= sourceEnd + 4) throw damaged();
      hold |= (pos < sourceEnd ? source[pos] : 0) << held;
      pos++;
      held += 8;
    }
    const value = hold & ((1 << count) - 1);
    hold >>>= count;
    held -= count;
    return value;
  }

  while (!final) {
    final = take(1) === 1;
    const type = take(2);
    if (type === 0) {
      pos -= held >> 3;
      hold = 0;
      held = 0;
      if (pos + 4 > sourceEnd) throw damaged();
      const length = source[pos] | (source[pos + 1] << 8);
      pos += 4;
      if (pos + length > sourceEnd || at + length > limit) throw damaged();
      out.set(source.subarray(pos, pos + length), at);
      pos += length;
      at += length;
      continue;
    }
    let literals = fixedLiterals;
    let distances = fixedDistances;
    if (type === 2) {
      const literalCount = take(5) + 257;
      const distanceCount = take(5) + 1;
      const lengthCount = take(4) + 4;
      lengthBuffer.fill(0);
      for (let i = 0; i < lengthCount; i++) lengthBuffer[CODE_LENGTH_ORDER[i]] = take(3);
      const lengthCodes = buildCodes(lengthBuffer, 0, 19);
      const total = literalCount + distanceCount;
      const lengths = new Uint8Array(total);
      for (let i = 0; i < total;) {
        while (held < 7) {
          hold |= (pos < sourceEnd ? source[pos] : 0) << held;
          pos++;
          held += 8;
        }
        const entry = lengthCodes.table[hold & ((1 << lengthCodes.bits) - 1)];
        const bits = entry & 15;
        if (!bits || pos > sourceEnd + 4) throw damaged();
        hold >>>= bits;
        held -= bits;
        const symbol = entry >> 4;
        if (symbol < 16) {
          lengths[i++] = symbol;
          continue;
        }
        const value = symbol === 16 ? (i ? lengths[i - 1] : 0) : 0;
        let repeat = symbol === 16 ? 3 + take(2) : symbol === 17 ? 3 + take(3) : 11 + take(7);
        while (repeat-- && i < total) lengths[i++] = value;
      }
      literals = buildCodes(lengths, 0, literalCount);
      distances = buildCodes(lengths, literalCount, total);
    } else if (type !== 1) throw damaged();

    const literalTable = literals.table;
    const literalMask = (1 << literals.bits) - 1;
    const distanceTable = distances.table;
    const distanceMask = (1 << distances.bits) - 1;
    for (;;) {
      while (held < 15) {
        hold |= (pos < sourceEnd ? source[pos] : 0) << held;
        pos++;
        held += 8;
      }
      const entry = literalTable[hold & literalMask];
      const bits = entry & 15;
      if (!bits || pos > sourceEnd + 4) throw damaged();
      hold >>>= bits;
      held -= bits;
      const symbol = entry >> 4;
      if (symbol < 256) {
        if (at >= limit) throw damaged();
        out[at++] = symbol;
        continue;
      }
      if (symbol === 256) break;
      if (symbol > 285) throw damaged();
      const length = LENGTH_BASE[symbol - 257] + (LENGTH_EXTRA[symbol - 257] ? take(LENGTH_EXTRA[symbol - 257]) : 0);
      while (held < 15) {
        hold |= (pos < sourceEnd ? source[pos] : 0) << held;
        pos++;
        held += 8;
      }
      const distanceEntry = distanceTable[hold & distanceMask];
      const distanceBits = distanceEntry & 15;
      if (!distanceBits) throw damaged();
      hold >>>= distanceBits;
      held -= distanceBits;
      const distanceSymbol = distanceEntry >> 4;
      if (distanceSymbol > 29) throw damaged();
      const distance = DISTANCE_BASE[distanceSymbol] + (DISTANCE_EXTRA[distanceSymbol] ? take(DISTANCE_EXTRA[distanceSymbol]) : 0);
      if (distance > at || at + length > limit) throw damaged();
      for (let end = at + length; at < end; at++) out[at] = out[at - distance];
    }
  }
  if (at !== limit) throw damaged();
  return base ? out.slice(base, limit) : out;
}
