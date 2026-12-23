/** Which addresses the Android app's reader opens itself. */
import { describe, expect, it } from 'vite-plus/test';
import { isReaderPage, readerLink } from '../src/index.js';

const page = 'https://books.example/reader/?src=%2Fapi%2Fv1%2Ffiles%2F1&edition=2';

describe('readerLink', () => {
  it('lets the reader page open, wherever the server sends it', () => {
    expect(readerLink('http://books.example/reader/?src=x', null)).toBe('stay');
    expect(readerLink(page, null)).toBe('stay');
  });
  it('stays for the page itself and the chapters it shows', () => {
    for (const url of [page, `${page}#top`, 'blob:https://books.example/1-2-3', 'about:srcdoc'])
      expect(readerLink(url, page)).toBe('stay');
  });
  it('opens other sites, and other pages of the server, outside', () => {
    for (const url of [
      'https://elsewhere.example/',
      'http://books.example/reader/',
      'https://books.example/settings',
      'https://books.example.elsewhere.example/reader/',
      'https://books.example@elsewhere.example/reader/',
      'mailto:someone@elsewhere.example',
    ])
      expect(readerLink(url, page)).toBe('outside');
  });
  it('opens nothing else', () => {
    for (const url of [
      'intent://x#Intent;end',
      'file:///sdcard/x',
      'tel:123',
      'javascript:1',
      'data:text/html,x',
    ])
      expect(readerLink(url, page)).toBe('block');
  });
});

describe('isReaderPage', () => {
  it('is only the page that opened', () => {
    expect(isReaderPage(page, page)).toBe(true);
    expect(isReaderPage('https://elsewhere.example/reader/', page)).toBe(false);
  });
});
