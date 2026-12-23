/** Which addresses the Android app's reader opens itself, and whose messages it takes. */
import { describe, expect, it } from 'vite-plus/test';
import { isFromReader, readerLink } from '../src/index.js';

const page = 'https://books.example/reader/?src=%2Fapi%2Fv1%2Ffiles%2F1&edition=2';

describe('readerLink', () => {
  it('stays for the page itself and the chapters it shows', () => {
    for (const url of [
      page,
      `${page}#top`,
      'https://books.example/reader/',
      'https://BOOKS.example:443/reader/?src=x',
      'blob:https://books.example/1-2-3',
      'about:blank',
      'about:srcdoc',
    ])
      expect(readerLink(url, page), url).toBe('stay');
    const local = 'http://10.0.2.2:4180/reader/?src=x';
    expect(readerLink(local, local)).toBe('stay');
    const inFolder = 'https://home.example/carrel/reader/?src=x';
    expect(readerLink(inFolder, inFolder)).toBe('stay');
  });
  it('opens other sites, and other pages of the server, outside', () => {
    for (const url of [
      'https://elsewhere.example/',
      'https://elsewhere.example/reader/',
      'http://books.example/reader/',
      'https://books.example:8443/reader/',
      'https://books.example',
      'https://books.example/settings',
      'https://books.example/reader/../settings',
      'https://books.example.elsewhere.example/reader/',
      'https://books.example@elsewhere.example/reader/',
      'https://books.example\\@elsewhere.example/reader/',
      'mailto:someone@elsewhere.example',
    ])
      expect(readerLink(url, page), url).toBe('outside');
  });
  it('opens nothing else', () => {
    for (const url of [
      'intent://x#Intent;end',
      'file:///sdcard/x',
      'tel:123',
      'javascript:1',
      'data:text/html,x',
      '',
    ])
      expect(readerLink(url, page), url).toBe('block');
  });
});

describe('isFromReader', () => {
  it('takes the page’s messages in both forms a web view gives', () => {
    for (const source of ['https://books.example', 'https://books.example/', page])
      expect(isFromReader(source, page), source).toBe(true);
    expect(isFromReader('http://10.0.2.2:4180', 'http://10.0.2.2:4180/reader/?src=x')).toBe(true);
  });
  it('takes no others', () => {
    for (const source of [
      'https://elsewhere.example',
      'https://elsewhere.example/reader/',
      'http://books.example',
      'https://books.example:8443',
      'https://books.example/settings',
      'https://books.example.elsewhere.example',
      'https://books.example@elsewhere.example',
      'null',
      'about:blank',
      '',
    ])
      expect(isFromReader(source, page), source).toBe(false);
  });
});
