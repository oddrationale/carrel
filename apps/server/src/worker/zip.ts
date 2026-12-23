/**
 * Read files out of a zip (an EPUB) without unpacking the rest. A small zip can unpack to far more
 * than the server has memory for, so there are limits: on what the zip says about itself, before
 * anything is unpacked, and again on what really comes out, because a zip can say anything.
 *
 * Only what is asked for is read from disk and unpacked, one file at a time. A book's pictures, fonts
 * and sound are never unpacked (apart from its cover), so they count only as entries.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { constants, inflateRawSync } from 'node:zlib';

const MB = 1024 * 1024;

export interface ZipLimits {
  entries: number;
  /** One file, unpacked */
  file: number;
  /** All the text together, and everything that is read from the zip */
  total: number;
}

/**
 * Well above real books: a long novel is 1 to 3 MB of text, the largest collected works and study
 * Bibles some tens of MB in files of a few MB, and big illustrated books have a few thousand files.
 */
export const ZIP_LIMITS: ZipLimits = { entries: 20_000, file: 50 * MB, total: 200 * MB };

/** The book is past one of the limits here or in parse.ts (it may be fine otherwise). */
export class TooBigError extends Error {}

interface Entry {
  method: number;
  packed: number;
  size: number;
  at: number;
}

const TEXT = /\.(x?html?|xml|opf|ncx)$/i;
/** Zip64: the real value is in the entry's extra field. */
const IN_EXTRA = 0xffffffff;

export class Zip {
  private entries = new Map<string, Entry>();
  private unpacked = 0;
  private fd: number;

  constructor(
    file: string,
    private limits: ZipLimits = ZIP_LIMITS,
  ) {
    this.fd = openSync(file, 'r');
    try {
      this.readDirectory(fstatSync(this.fd).size);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  close() {
    closeSync(this.fd);
  }

  private bytes(at: number, length: number): Buffer {
    const buf = Buffer.alloc(length);
    if (at < 0 || readSync(this.fd, buf, 0, length, at) !== length)
      throw new Error('The zip is damaged.');
    return buf;
  }

  private readDirectory(fileSize: number) {
    // The end record is the last thing in the file, before a comment of up to 64 KB.
    const tailSize = Math.min(fileSize, 22 + 0xffff);
    const tail = this.bytes(fileSize - tailSize, tailSize);
    const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (end < 0 || end + 22 > tail.length) throw new Error('Not a zip file.');
    let count = tail.readUInt16LE(end + 10);
    let length = tail.readUInt32LE(end + 12);
    let start = tail.readUInt32LE(end + 16);
    if (count === 0xffff || length === IN_EXTRA || start === IN_EXTRA) {
      const locator = end - 20;
      if (locator >= 0 && tail.readUInt32LE(locator) === 0x07064b50) {
        const end64 = this.bytes(Number(tail.readBigUInt64LE(locator + 8)), 56);
        count = Number(end64.readBigUInt64LE(32));
        length = Number(end64.readBigUInt64LE(40));
        start = Number(end64.readBigUInt64LE(48));
      }
    }
    // (1 KB is a generous name and extra field.)
    if (count > this.limits.entries || length > this.limits.entries * 1024)
      throw new TooBigError('The zip has too many files.');

    const dir = this.bytes(start, length);
    let text = 0;
    for (let i = 0, p = 0; i < count; i++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50)
        throw new Error('The zip is damaged.');
      const nameEnd = p + 46 + dir.readUInt16LE(p + 28);
      const extraEnd = nameEnd + dir.readUInt16LE(p + 30);
      const utf8 = dir.readUInt16LE(p + 8) & 0x800;
      const name = dir.toString(utf8 ? 'utf8' : 'latin1', p + 46, nameEnd);
      const e: Entry = {
        method: dir.readUInt16LE(p + 10),
        packed: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        at: dir.readUInt32LE(p + 42),
      };
      if ([e.packed, e.size, e.at].includes(IN_EXTRA))
        this.readZip64(e, dir.subarray(nameEnd, extraEnd));
      if (TEXT.test(name)) {
        text += e.size;
        if (e.size > this.limits.file || text > this.limits.total)
          throw new TooBigError('The zip’s text is too big.');
      }
      this.entries.set(name, e);
      p = extraEnd + dir.readUInt16LE(p + 32);
    }
  }

  private readZip64(e: Entry, extra: Buffer) {
    for (let p = 0; p + 4 <= extra.length; p += 4 + extra.readUInt16LE(p + 2)) {
      if (extra.readUInt16LE(p) !== 1) continue;
      let at = p + 4;
      for (const k of ['size', 'packed', 'at'] as const)
        if (e[k] === IN_EXTRA) {
          if (at + 8 > extra.length) throw new Error('The zip is damaged.');
          e[k] = Number(extra.readBigUInt64LE(at));
          at += 8;
        }
      return;
    }
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** One file, unpacked; undefined when it isn't in the zip. */
  read(name: string): Buffer | undefined {
    const e = this.entries.get(name);
    if (!e) return undefined;
    const max = Math.min(this.limits.file, this.limits.total - this.unpacked);
    if (e.size > max || (e.method === 0 && e.packed > max))
      throw new TooBigError('A file in the zip is too big.');
    const header = this.bytes(e.at, 30);
    if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('The zip is damaged.');
    const data = this.bytes(
      e.at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28),
      // Packed files are hardly ever larger than what they hold.
      Math.min(e.packed, max + MB),
    );
    const out = e.method === 0 ? data : this.inflate(e.method, data, max);
    this.unpacked += out.length;
    return out;
  }

  private inflate(method: number, data: Buffer, max: number): Buffer {
    if (method !== 8) throw new Error('The zip is packed in a way Carrel can’t read.');
    if (max <= 0) throw new TooBigError('The zip’s text is too big.');
    try {
      return inflateRawSync(data, {
        maxOutputLength: max,
        // Don't refuse a file whose end is missing.
        finishFlush: constants.Z_SYNC_FLUSH,
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
        throw new TooBigError('A file in the zip is too big.');
      throw e;
    }
  }
}
