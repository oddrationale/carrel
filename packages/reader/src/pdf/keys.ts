import type { PdfReaderHandle } from './types.js';

/** Moves and zooms by keyboard. Returns whether the key was one of these. */
export function pdfKey(reader: PdfReaderHandle, e: KeyboardEvent): boolean {
  if (e.altKey) return false;
  if (e.ctrlKey || e.metaKey) {
    // The browser's own zoom would only make the buttons larger.
    if (e.key === '+' || e.key === '=') reader.zoomBy(1.25);
    else if (e.key === '-') reader.zoomBy(0.8);
    else return false;
    return true;
  }
  switch (e.key) {
    case 'ArrowDown':
      reader.scroll(1, 'line');
      return true;
    case 'ArrowUp':
      reader.scroll(-1, 'line');
      return true;
    case 'PageDown':
      reader.scroll(1, 'page');
      return true;
    case 'PageUp':
      reader.scroll(-1, 'page');
      return true;
    case ' ':
      reader.scroll(e.shiftKey ? -1 : 1, 'page');
      return true;
    case 'ArrowRight':
      reader.turn('right');
      return true;
    case 'ArrowLeft':
      reader.turn('left');
      return true;
    case 'Home':
      void reader.goToPage(1);
      return true;
    case 'End':
      void reader.goTo({ fraction: 1 });
      return true;
    case '+':
    case '=':
      reader.zoomBy(1.25);
      return true;
    case '-':
      reader.zoomBy(0.8);
      return true;
    case '0':
      reader.setFit('width');
      return true;
    default:
      return false;
  }
}
