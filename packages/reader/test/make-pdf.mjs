// Makes PDFs for the tests and for trying things out: books with an outline, links and pictures, of any
// length, in the shapes real files have. Nothing here is anyone's book.
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (b) => createHash('md5').update(b).digest();
const rc4 = (key, data) => {
  // (OpenSSL 3 no longer has RC4 without its legacy part.)
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
};

const text = (s) => `(${s.replace(/[\\()]/g, '\\$&')})`;

/** An uncompressed picture of coloured stripes. */
export const stripes = (
  width,
  height,
  colours = [
    [200, 40, 40],
    [40, 90, 200],
    [250, 210, 40],
  ],
) => {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgb.set(colours[Math.floor((x / width) * colours.length)], (y * width + x) * 3);
  return { width, height, filter: 'FlateDecode', data: deflateSync(rgb) };
};

/**
 * `pages`: a list of `{ size, lines, links, image, content, rotate, filler }`, or their number.
 * - links: `{ rect, page, y }`, `{ rect, name }`, `{ rect, url }` or `{ rect, action }` (a raw action)
 * - image: `{ width, height, filter, data, at: [x, y, w, h] }`
 * - filler: this many random bytes beside the page, to make the file as large as a real one
 * `tree`: how the pages hang together: 'flat' (all under one parent) or 'deep' (ten to a branch).
 * `outline`: `[{ title, page, y, name, items }]`. `names`: `{ name: page }`.
 */
export function makePdf({
  pages = 3,
  tree = 'flat',
  outline = [],
  names = {},
  title = '',
  password = null,
  catalog = '',
} = {}) {
  const list = Array.from(
    typeof pages === 'number' ? { length: pages } : pages,
    (page) => page ?? {},
  );
  const chunks = [];
  let length = 0;
  const offsets = [];
  const write = (part) => {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  let next = 1;
  const take = () => next++;

  const id = md5(Buffer.from('carrel test'));
  let key = null;
  let encrypt = '';
  if (password !== null) {
    const user = Buffer.concat([Buffer.from(password), PAD]).subarray(0, 32);
    const owner = rc4(md5(user).subarray(0, 5), user);
    const rights = Buffer.alloc(4);
    rights.writeInt32LE(-4);
    key = md5(Buffer.concat([user, owner, rights, id])).subarray(0, 5);
    encrypt = `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${rc4(key, PAD).toString('hex')}> /P -4 >>`;
  }
  const lock = (n, data) => {
    if (!key) return data;
    const own = md5(
      Buffer.concat([key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])]),
    );
    return rc4(own.subarray(0, 10), data);
  };
  const object = (n, body, stream) => {
    offsets[n] = length;
    write(`${n} 0 obj\n`);
    if (stream) {
      const data = lock(n, stream);
      write(`<< ${body} /Length ${data.length} >>\nstream\n`);
      write(data);
      write('\nendstream');
    } else write(body);
    write('\nendobj\n');
  };

  write('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
  const root = take();
  const top = take();
  const font = take();
  const pageIds = list.map(take);
  const branches = [];
  if (tree === 'deep')
    for (let i = 0; i < list.length; i += 10)
      branches.push({ id: take(), kids: pageIds.slice(i, i + 10) });
  const parentOf = (i) => (tree === 'deep' ? branches[Math.floor(i / 10)].id : top);
  const dest = ({ page, y, name }) =>
    name ? text(name) : `[${pageIds[page - 1]} 0 R /XYZ 0 ${y ?? 'null'} null]`;

  object(
    font,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
  );
  list.forEach((page, i) => {
    const [width, height] = page.size ?? [432, 648];
    const lines = page.lines ?? [
      `Page ${i + 1}`,
      ...Array.from(
        { length: 28 },
        (_, n) => `Line ${n + 1} of page ${i + 1}, a sentence to be read.`,
      ),
    ];
    const contents = take();
    let resources = `/Font << /F ${font} 0 R >>`;
    let draw = page.content ?? '';
    if (page.image) {
      const image = take();
      const {
        width: w,
        height: h,
        filter,
        data,
        at = [0, 0, width, height],
        space = 'RGB',
      } = page.image;
      object(
        image,
        `/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8${filter === 'JPXDecode' ? '' : ` /ColorSpace /Device${space}`} /Filter /${filter}`,
        data,
      );
      resources += ` /XObject << /I ${image} 0 R >>`;
      draw += `q ${at[2]} 0 0 ${at[3]} ${at[0]} ${at[1]} cm /I Do Q\n`;
    }
    draw += `BT /F 12 Tf 0 g 48 ${height - 60} Td 19 TL\n${lines.map((l) => `${text(l)} Tj T*`).join('\n')}\nET`;
    object(contents, '/Filter /FlateDecode', deflateSync(Buffer.from(draw, 'latin1')));
    const links = (page.links ?? []).map((link) => {
      const n = take();
      const target = link.url
        ? `/A << /S /URI /URI ${text(link.url)} >>`
        : link.action
          ? `/A ${link.action}`
          : `/Dest ${dest(link)}`;
      object(
        n,
        `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${link.rect.join(' ')}] ${target} >>`,
      );
      return `${n} 0 R`;
    });
    object(
      pageIds[i],
      `<< /Type /Page /Parent ${parentOf(i)} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << ${resources} >> /Contents ${contents} 0 R${page.rotate ? ` /Rotate ${page.rotate}` : ''}${links.length ? ` /Annots [${links.join(' ')}]` : ''} >>`,
    );
    if (page.filler) object(take(), '', randomBytes(page.filler));
  });
  for (const { id: branch, kids } of branches)
    object(
      branch,
      `<< /Type /Pages /Parent ${top} 0 R /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`,
    );
  object(
    top,
    `<< /Type /Pages /Count ${list.length} /Kids [${(branches.length ? branches.map((b) => b.id) : pageIds).map((k) => `${k} 0 R`).join(' ')}] >>`,
  );

  let extra = catalog;
  const outlineOf = (items, parent) => {
    const ids = items.map(take);
    items.forEach((item, i) => {
      const inside = item.items?.length ? outlineOf(item.items, ids[i]) : '';
      const target = item.page || item.name ? `/Dest ${dest(item)}` : '';
      const beside = `${i ? `/Prev ${ids[i - 1]} 0 R ` : ''}${ids[i + 1] ? `/Next ${ids[i + 1]} 0 R` : ''}`;
      object(
        ids[i],
        `<< /Title ${text(item.title)} /Parent ${parent} 0 R ${beside} ${target} ${inside} >>`,
      );
    });
    return `/First ${ids[0]} 0 R /Last ${ids.at(-1)} 0 R /Count ${ids.length}`;
  };
  if (outline.length) {
    const n = take();
    object(n, `<< /Type /Outlines ${outlineOf(outline, n)} >>`);
    extra += ` /Outlines ${n} 0 R`;
  }
  const named = Object.entries(names).sort(([a], [b]) => (a < b ? -1 : 1));
  if (named.length)
    extra += ` /Names << /Dests << /Names [${named.map(([name, page]) => `${text(name)} ${dest({ page })}`).join(' ')}] >> >>`;
  object(root, `<< /Type /Catalog /Pages ${top} 0 R ${extra} >>`);
  const info = take();
  object(info, `<< /Title ${text(title)} >>`);

  const start = length;
  write(`xref\n0 ${next}\n0000000000 65535 f \n`);
  for (let n = 1; n < next; n++) write(`${String(offsets[n] ?? 0).padStart(10, '0')} 00000 n \n`);
  write(
    `trailer\n<< /Size ${next} /Root ${root} 0 R /Info ${info} 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]${encrypt ? ` /Encrypt ${encrypt}` : ''} >>\nstartxref\n${start}\n%%EOF\n`,
  );
  return Buffer.concat(chunks);
}
