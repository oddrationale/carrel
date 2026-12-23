/**
 * Whether an EPUB has a fixed layout, from a few small pieces of the file: the list of files at the end
 * of the zip, META-INF/container.xml, and the package file that one names. The API doesn't say it.
 */
import { inflateRawSync } from 'node:zlib';

/** Reads bytes [start, end) of the file. */
export type ReadBytes = (start: number, end: number) => Promise<Buffer>;

const TAIL = 64 * 1024;

interface Entry {
  offset: number;
  packed: number;
  method: number;
}

export async function isFixedLayout(read: ReadBytes, size: number): Promise<boolean> {
  const tailAt = Math.max(0, size - TAIL);
  const tail = await read(tailAt, size);
  const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('not a zip file');
  const listSize = tail.readUInt32LE(end + 12);
  const listAt = tail.readUInt32LE(end + 16);
  const list =
    listAt >= tailAt
      ? tail.subarray(listAt - tailAt, listAt - tailAt + listSize)
      : await read(listAt, listAt + listSize);
  const files = entries(list);

  const text = async (name: string) => {
    const e = files.get(name);
    if (!e) throw new Error('a file is missing from the EPUB');
    // The name and extra field in front of the data can differ from the list's; 1 KB is ample.
    const raw = await read(e.offset, Math.min(size, e.offset + 30 + 1024 + e.packed));
    const from = 30 + raw.readUInt16LE(26) + raw.readUInt16LE(28);
    const data = raw.subarray(from, from + e.packed);
    return (e.method === 8 ? inflateRawSync(data) : data).toString('utf8');
  };
  const container = await text('META-INF/container.xml');
  const path = /<(?:\w+:)?rootfile\b[^>]*\bfull-path\s*=\s*["']([^"']+)["']/.exec(container)?.[1];
  if (!path) throw new Error('no package file in the EPUB');
  const opf = await text(path);
  const layout =
    /<(?:\w+:)?meta\b[^>]*\bproperty\s*=\s*["']rendition:layout["'][^>]*>\s*([\w-]+)\s*</.exec(
      opf,
    )?.[1];
  if (layout) return layout === 'pre-paginated';
  // Older books say it in a file for one shop's app, which the reader goes by too.
  for (const shop of ['apple.ibooks', 'kobobooks']) {
    const name = `META-INF/com.${shop}.display-options.xml`;
    if (files.has(name))
      return /<option\b[^>]*\bname\s*=\s*["']fixed-layout["'][^>]*>\s*true\s*</.test(
        await text(name),
      );
  }
  return false;
}

function entries(list: Buffer): Map<string, Entry> {
  const files = new Map<string, Entry>();
  for (let at = 0; at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50;) {
    const name = list.readUInt16LE(at + 28);
    files.set(list.toString('utf8', at + 46, at + 46 + name), {
      method: list.readUInt16LE(at + 10),
      packed: list.readUInt32LE(at + 20),
      offset: list.readUInt32LE(at + 42),
    });
    at += 46 + name + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
  }
  return files;
}
