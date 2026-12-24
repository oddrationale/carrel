// Makes PDFs for the tests and for trying things out: books with an outline, links and pictures, of any
// length, in the shapes real files have. Nothing here is anyone's book.
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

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
 * `apart`: this many random bytes before and after the title, so that it is in a part of the file of its own.
 * `outline`: `[{ title, page, y, name, items }]`. `names`: `{ name: page }`.
 */
export function makePdf({
  pages = 3,
  tree = 'flat',
  outline = [],
  names = {},
  title = '',
  catalog = '',
  apart = 0,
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

  const id = '0123456789abcdef0123456789abcdef';
  const object = (n, body, stream) => {
    offsets[n] = length;
    write(`${n} 0 obj\n`);
    if (stream) {
      write(`<< ${body} /Length ${stream.length} >>\nstream\n`);
      write(stream);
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
  if (apart) object(take(), '', randomBytes(apart));
  object(info, `<< /Title ${text(title)} >>`);
  if (apart) object(take(), '', randomBytes(apart));

  const start = length;
  write(`xref\n0 ${next}\n0000000000 65535 f \n`);
  for (let n = 1; n < next; n++) write(`${String(offsets[n] ?? 0).padStart(10, '0')} 00000 n \n`);
  write(
    `trailer\n<< /Size ${next} /Root ${root} 0 R /Info ${info} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${start}\n%%EOF\n`,
  );
  return Buffer.concat(chunks);
}
