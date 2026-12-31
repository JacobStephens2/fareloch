/** Reads the variable-length numbers and strings a pack is made of. */
export class ByteReader {
  readonly bytes: Uint8Array;
  pos: number;

  constructor(bytes: Uint8Array, pos = 0) {
    this.bytes = bytes;
    this.pos = pos;
  }

  byte(): number {
    if (this.pos >= this.bytes.length) throw new Error('Food pack block ended early');
    return this.bytes[this.pos++];
  }

  /** Up to 2^53, so whole barcodes fit. */
  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.byte();
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  }

  slice(length: number): Uint8Array {
    const end = this.pos + length;
    if (end > this.bytes.length) throw new Error('Food pack block ended early');
    const part = this.bytes.subarray(this.pos, end);
    this.pos = end;
    return part;
  }

  text(length = this.varint()): string {
    return decodeText(this.slice(length));
  }

  /** A sorted word list in which each word stores how much it shares with the one before. */
  words(count: number): string[] {
    const words: string[] = new Array(count);
    let previous = '';
    for (let i = 0; i < count; i++) {
      const shared = this.byte();
      previous = previous.slice(0, shared) + this.text();
      words[i] = previous;
    }
    return words;
  }
}

const decoder = new TextDecoder();

export function decodeText(bytes: Uint8Array): string {
  if (bytes.length < 24) {
    let text = '';
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] > 127) return decoder.decode(bytes);
      text += String.fromCharCode(bytes[i]);
    }
    return text;
  }
  return decoder.decode(bytes);
}
