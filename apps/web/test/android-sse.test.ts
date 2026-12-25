/** The Android app's stream of live updates: it says when it is open, and when it isn't any more. */
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { openEventStream } from '../../mobile/src/lib/sse';

class Request {
  static all: Request[] = [];
  readyState = 0;
  status = 0;
  responseText = '';
  type = 'text/event-stream';
  onreadystatechange: (() => void) | null = null;
  aborted = false;
  open() {}
  setRequestHeader() {}
  getResponseHeader = () => this.type;
  send() {
    Request.all.push(this);
  }
  abort() {
    this.aborted = true;
    this.end();
  }
  hears(text: string) {
    this.readyState = 3;
    this.status = 200;
    this.responseText += text;
    this.onreadystatechange?.();
  }
  end(status = this.status) {
    this.readyState = 4;
    this.status = status;
    this.onreadystatechange?.();
  }
}
const last = () => Request.all.at(-1)!;
const wait = (ms: number) => vi.advanceTimersByTime(ms);

const on = { event: vi.fn(), open: vi.fn(), lost: vi.fn(), refused: vi.fn() };
let stream: ReturnType<typeof openEventStream>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('XMLHttpRequest', Request);
  Request.all = [];
  for (const f of Object.values(on)) f.mockReset();
  stream = openEventStream('http://server/events', on.event, {
    onOpen: on.open,
    onLost: on.lost,
    onRefused: on.refused,
  });
});
afterEach(() => {
  stream.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('stays open as long as the server says something', () => {
  last().hears('event: hello\ndata: 1\n\n');
  for (let i = 0; i < 10; i++) {
    wait(25_000);
    last().hears(': ping\n\n');
  }
  expect(on.event.mock.calls).toEqual([['hello', '1']]);
  expect(Request.all).toHaveLength(1);
  expect(on.open).toHaveBeenCalledTimes(1);
  expect(on.lost).not.toHaveBeenCalled();
});

it('is lost when it falls silent, and is opened again', () => {
  last().hears(': ping\n\n');
  wait(41_000);
  expect(on.lost.mock.calls).toEqual([[true]]);
  expect(Request.all).toHaveLength(2);
  expect(Request.all[0]!.aborted).toBe(true);
  // There is still no network: it wasn't open this time.
  last().end(0);
  wait(120_000);
  expect(on.lost.mock.calls).toEqual([[true], [false]]);
  last().hears(': ping\n\n');
  expect(on.open).toHaveBeenCalledTimes(2);
});

it('is lost when it ends or is refused, but not when it is closed', () => {
  last().hears(': ping\n\n');
  last().end();
  expect(on.lost.mock.calls).toEqual([[true]]);
  wait(2_000);
  last().end(401);
  expect(on.refused).toHaveBeenCalledTimes(1);
  wait(60_000);
  last().hears(': ping\n\n');
  stream.close();
  wait(300_000);
  expect(on.lost.mock.calls).toEqual([[true], [false]]);
  expect(Request.all).toHaveLength(3);
});

it('isn’t open when a page answers for the server, and tries less and less often', () => {
  for (const pause of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
    last().type = 'text/html; charset=utf-8';
    last().hears('<p>Sign in to this Wi-Fi</p>\n\n');
    last().end();
    const asked = Request.all.length;
    wait(pause - 1);
    expect(Request.all).toHaveLength(asked);
    wait(1);
    expect(Request.all).toHaveLength(asked + 1);
  }
  expect(on.open).not.toHaveBeenCalled();
  expect(on.lost.mock.calls.every(([wasOpen]) => !wasOpen)).toBe(true);
});
