/**
 * What a page asked for, so that a check that fails can say what was missing. It only listens. Paths are written
 * without ids and queries, which can hold tokens.
 */
import type { Page, Request } from 'playwright-core';
import { REFUSED, shapeOf } from './guard.js';

const MOST = 8;
const listed = (what: string[]) =>
  what.slice(0, MOST).join(', ') + (what.length > MOST ? ` and ${what.length - MOST} more` : '');

export class Requests {
  private readonly open = new Map<Request, number>();
  private readonly failed: string[] = [];
  /** The app's own script: the first one that its page asks for from /assets/. */
  private script: Request | null = null;
  private scriptIs = 'wasn’t asked for';

  constructor(
    page: Page,
    private readonly base: string,
  ) {
    page.on('request', (r) => {
      if (!/^https?:/.test(r.url())) return;
      if (isNewPage(r, page)) {
        this.script = null;
        this.scriptIs = 'wasn’t asked for';
      }
      if (!this.script && r.resourceType() === 'script' && /\/assets\//.test(this.name(r))) {
        this.script = r;
        this.scriptIs = 'hadn’t loaded';
      }
      // (Live updates stay open for as long as the page does.)
      if (r.resourceType() !== 'eventsource') this.open.set(r, Date.now());
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && res.status() !== REFUSED)
        this.failed.push(`${this.name(res.request())} (${res.status()})`);
      else if (res.request() === this.script) this.scriptIs = 'had only begun to load';
    });
    page.on('requestfinished', (r) => {
      this.open.delete(r);
      if (r === this.script && this.scriptIs === 'had only begun to load')
        this.scriptIs = 'had loaded';
    });
    page.on('requestfailed', (r) => {
      this.open.delete(r);
      this.failed.push(`${this.name(r)} (${r.failure()?.errorText ?? 'failed'})`);
    });
  }

  private name(r: Request): string {
    const url = new URL(r.url());
    return url.origin === new URL(this.base).origin
      ? shapeOf(r.method(), url.pathname)
      : `${r.method()} another address`;
  }

  /** As they are now. */
  toString(): string {
    const now = Date.now();
    const open = [...this.open].map(
      ([r, at]) => `${this.name(r)} (${((now - at) / 1000).toFixed(1)} s)`,
    );
    return (
      `The app’s script ${this.scriptIs}. ` +
      `Still open: ${listed(open) || 'nothing'}. Failed: ${listed(this.failed) || 'nothing'}.`
    );
  }
}

function isNewPage(r: Request, page: Page): boolean {
  if (!r.isNavigationRequest()) return false;
  try {
    return r.frame() === page.mainFrame();
  } catch {
    return true; // Its frame isn't there yet: only a new page's can be that early.
  }
}
