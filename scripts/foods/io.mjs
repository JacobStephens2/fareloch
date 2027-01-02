// Streaming readers: gzip lines, CSV files inside a zip, JSON Lines. No file is held in memory.
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { createGunzip } from 'node:zlib';

/** Yields arrays of line Buffers (without the newline) from a readable stream. */
export async function* lineBatches(stream) {
  let rest = null;
  for await (const chunk of stream) {
    const buf = rest ? Buffer.concat([rest, chunk]) : chunk;
    const lines = [];
    let start = 0;
    for (let end = buf.indexOf(10, start); end !== -1; end = buf.indexOf(10, start)) {
      lines.push(buf.subarray(start, end));
      start = end + 1;
    }
    rest = start < buf.length ? buf.subarray(start) : null;
    if (lines.length) yield lines;
  }
  if (rest) yield [rest];
}

export function gunzipLines(path) {
  return lineBatches(createReadStream(path, { highWaterMark: 1 << 20 }).pipe(createGunzip({ chunkSize: 1 << 20 })));
}

export async function* jsonLines(path) {
  for await (const lines of lineBatches(createReadStream(path, { highWaterMark: 1 << 20 }))) {
    for (const line of lines) if (line.length > 1) yield JSON.parse(line.toString('utf8'));
  }
}

/** Streams one member of a zip through `unzip -p`. Nothing is written to disk. */
export function zipMember(zip, member) {
  const child = spawn('unzip', ['-p', zip, member], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.on('close', (code) => {
    if (code) child.stdout.destroy(new Error(`unzip ${zip} ${member} ended with ${code}`));
  });
  return child.stdout;
}

/** Splits CSV text into rows. Handles quotes, doubled quotes and newlines inside quotes. */
export class CsvParser {
  #field = '';
  #row = [];
  #quoted = false;
  #pendingQuote = false;

  push(text) {
    const rows = [];
    let i = 0;
    const n = text.length;
    while (i < n) {
      if (this.#quoted) {
        if (this.#pendingQuote) {
          this.#pendingQuote = false;
          if (text[i] === '"') { this.#field += '"'; i++; continue; }
          this.#quoted = false;
          continue;
        }
        const q = text.indexOf('"', i);
        if (q === -1) { this.#field += text.slice(i); i = n; } else {
          this.#field += text.slice(i, q);
          this.#pendingQuote = true;
          i = q + 1;
        }
        continue;
      }
      const c = text[i];
      if (c === '"' && this.#field === '') { this.#quoted = true; i++; continue; }
      if (c === ',') { this.#row.push(this.#field); this.#field = ''; i++; continue; }
      if (c === '\n') { this.#endRow(rows); i++; continue; }
      if (c === '\r') { i++; continue; }
      let j = i + 1;
      while (j < n && text[j] !== ',' && text[j] !== '\n' && text[j] !== '\r') j++;
      this.#field += text.slice(i, j);
      i = j;
    }
    return rows;
  }

  #endRow(rows) {
    this.#row.push(this.#field);
    if (this.#row.length > 1 || this.#row[0] !== '') rows.push(this.#row);
    this.#row = [];
    this.#field = '';
  }

  end() {
    const rows = [];
    this.#quoted = false;
    this.#pendingQuote = false;
    if (this.#field !== '' || this.#row.length) this.#endRow(rows);
    return rows;
  }
}

/** Calls onRow(get) for every data row; get('column') returns the text. */
export async function readCsv(stream, onRow) {
  stream.setEncoding('utf8');
  const parser = new CsvParser();
  let index = null;
  let row;
  const get = (name) => row[index.get(name)] ?? '';
  const take = (rows) => {
    for (const r of rows) {
      if (!index) { index = new Map(r.map((h, i) => [h, i])); continue; }
      row = r;
      onRow(get);
    }
  };
  for await (const chunk of stream) take(parser.push(chunk));
  take(parser.end());
}

/** Buffered JSON Lines writer. */
export class JsonlWriter {
  #out;
  #parts = [];
  #size = 0;
  constructor(path) { this.#out = createWriteStream(path); }
  async write(value) {
    const s = JSON.stringify(value) + '\n';
    this.#parts.push(s);
    this.#size += s.length;
    if (this.#size > 1 << 20) await this.#flush();
  }
  async #flush() {
    const s = this.#parts.join('');
    this.#parts = [];
    this.#size = 0;
    if (!this.#out.write(s)) await once(this.#out, 'drain');
  }
  async close() {
    await this.#flush();
    this.#out.end();
    await once(this.#out, 'finish');
  }
}
