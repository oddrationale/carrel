/** For tests: a small, valid EPUB with one chapter. */
import { strToU8, zipSync } from 'fflate';

export function epub(title: string, author: string, paragraphs: string[], cover?: Buffer): Buffer {
  const page = (body: string) =>
    `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head><body>${body}</body></html>`;
  return Buffer.from(
    zipSync(
      {
        mimetype: [strToU8('application/epub+zip'), { level: 0 }],
        'META-INF/container.xml': strToU8(
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        ),
        'content.opf':
          strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>${cover ? '<item id="cover" href="cover.jpg" properties="cover-image" media-type="image/jpeg"/>' : ''}</manifest>
<spine><itemref idref="c1"/></spine></package>`),
        ...(cover ? { 'cover.jpg': new Uint8Array(cover) } : {}),
        'nav.xhtml': strToU8(
          page('<nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1</a></li></ol></nav>'),
        ),
        'c1.xhtml': strToU8(
          page(`<h2>Chapter 1</h2>${paragraphs.map((p) => `<p>${p}</p>`).join('')}`),
        ),
      },
      // (The same book is the same file, whenever it's made.)
      { mtime: new Date(2020, 0, 1) },
    ),
  );
}
