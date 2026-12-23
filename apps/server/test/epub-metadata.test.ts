import { describe, expect, it } from 'vite-plus/test';
import { parseOpfMetadata } from '../src/worker/epub.js';

const opf = (metadata: string) => `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>
</package>`;

describe('parseOpfMetadata dates', () => {
  const year = (date: string) =>
    parseOpfMetadata(opf(`<dc:title>T</dc:title><dc:date>${date}</dc:date>`)).meta.year;
  it('reads the year and ignores dates that stand for "unknown"', () => {
    expect(year('1817-12-20')).toBe(1817);
    expect(year('0101-01-01T00:00:00+00:00')).toBeUndefined();
    expect(year('0100-12-31T19:00:00-05:00')).toBeUndefined();
    expect(year('0001-01-01')).toBeUndefined();
    expect(year('9999')).toBeUndefined();
    expect(year('unknown')).toBeUndefined();
  });
});

describe('parseOpfMetadata description', () => {
  it('drops the tags and turns each entity into its character once', () => {
    const { meta } = parseOpfMetadata(
      opf(
        '<dc:title>T</dc:title><dc:description><![CDATA[<p>Q&amp;A: &lt;b&gt; is &amp;lt;b&amp;gt;</p>]]></dc:description>',
      ),
    );
    expect(meta.description).toBe('Q&A: <b> is &lt;b&gt;');
  });
});

describe('parseOpfMetadata creators', () => {
  it('counts a creator with several refined roles as an author when one of them is aut (Standard Ebooks)', () => {
    const { meta } = parseOpfMetadata(
      opf(`
      <dc:title id="title">Moby Dick</dc:title>
      <dc:creator id="author">Herman Melville</dc:creator>
      <meta property="file-as" refines="#author">Melville, Herman</meta>
      <meta property="role" refines="#author" scheme="marc:relators">ann</meta>
      <meta property="role" refines="#author" scheme="marc:relators">aut</meta>
      <meta property="role" refines="#author" scheme="marc:relators">dto</meta>
      <dc:contributor id="artist">Albert Pinkham Ryder</dc:contributor>
      <meta property="role" refines="#artist" scheme="marc:relators">art</meta>`),
    );
    expect(meta.authors).toEqual(['Herman Melville']);
  });

  it('treats a creator with no role as an author and skips non-author roles', () => {
    const { meta } = parseOpfMetadata(
      opf(`
      <dc:title>Frankenstein</dc:title>
      <dc:creator>Mary Shelley</dc:creator>
      <dc:creator id="ill">Someone Else</dc:creator>
      <meta property="role" refines="#ill" scheme="marc:relators">ill</meta>`),
    );
    expect(meta.authors).toEqual(['Mary Shelley']);
  });

  it('reads narrators', () => {
    const { meta } = parseOpfMetadata(
      opf(`
      <dc:title>Alice</dc:title>
      <dc:creator id="a">Lewis Carroll</dc:creator>
      <meta property="role" refines="#a">aut</meta>
      <dc:contributor id="n">A Reader</dc:contributor>
      <meta property="role" refines="#n">nrt</meta>`),
    );
    expect(meta.authors).toEqual(['Lewis Carroll']);
    expect(meta.narrators).toEqual(['A Reader']);
  });
});
