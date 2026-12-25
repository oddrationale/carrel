import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { S3Config } from '../src/config.js';

/** A tiny S3 stand-in: PUT, GET (with ranges), HEAD and DELETE of objects, and the three multipart calls. */
export class FakeS3 {
  /** Changes the bytes of the next upload, like a broken copy. */
  corruptNext = false;
  objects = new Map<string, Buffer>();
  uploads = new Map<string, Map<number, Buffer>>();
  /** What happens to a request before its answer */
  before?: (req: IncomingMessage) => void;
  requests: { method: string; url: string; auth: string }[] = [];
  /** Asked, and not answered yet */
  unanswered = new Set<IncomingMessage>();
  server: Server;
  port = 0;

  constructor() {
    this.server = createServer((req, res) => {
      this.unanswered.add(req);
      res.on('close', () => this.unanswered.delete(req));
      this.before?.(req);
      void this.handle(req).then(
        ({ status, body, headers }) => {
          res.writeHead(status, headers ?? {});
          res.end(body ?? '');
        },
        () => {
          res.writeHead(500);
          res.end();
        },
      );
    });
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
  }

  private async handle(
    req: IncomingMessage,
  ): Promise<{ status: number; body?: string | Buffer; headers?: Record<string, string> }> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://x');
    this.requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      auth: req.headers.authorization ?? '',
    });
    if (!String(req.headers.authorization).startsWith('AWS4-HMAC-SHA256 ')) return { status: 403 };
    const key = decodeURIComponent(url.pathname);
    const uploadId = url.searchParams.get('uploadId');
    if (req.method === 'POST' && url.searchParams.has('uploads')) {
      const id = `up${this.uploads.size + 1}`;
      this.uploads.set(id, new Map());
      return {
        status: 200,
        body: `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      };
    }
    if (req.method === 'PUT' && uploadId) {
      const n = Number(url.searchParams.get('partNumber'));
      this.uploads.get(uploadId)?.set(n, body);
      return { status: 200, headers: { etag: `"etag-${n}"` } };
    }
    if (req.method === 'POST' && uploadId) {
      const parts = this.uploads.get(uploadId)!;
      const order = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) =>
        Number(m[1]),
      );
      this.objects.set(key, Buffer.concat(order.map((n) => parts.get(n)!)));
      this.uploads.delete(uploadId);
      return { status: 200, body: '<CompleteMultipartUploadResult/>' };
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const o = this.objects.get(key);
      if (!o) return { status: 404 };
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
      const part = m ? o.subarray(Number(m[1]), m[2] ? Number(m[2]) + 1 : undefined) : o;
      return {
        status: m ? 206 : 200,
        headers: {
          'content-length': String(part.length),
          ...(m
            ? { 'content-range': `bytes ${m[1]}-${Number(m[1]) + part.length - 1}/${o.length}` }
            : {}),
        },
        ...(req.method === 'GET' ? { body: part } : {}),
      };
    }
    if (req.method === 'PUT') {
      this.objects.set(key, this.corruptNext ? Buffer.alloc(body.length) : body);
      this.corruptNext = false;
      return { status: 200, headers: { etag: '"x"' } };
    }
    if (req.method === 'DELETE') {
      this.objects.delete(key);
      return { status: 204 };
    }
    return { status: 400 };
  }

  config(): S3Config {
    return {
      endpoint: `http://127.0.0.1:${this.port}`,
      bucket: 'books',
      region: 'auto',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      prefix: 'carrel/',
      pathStyle: true,
    };
  }
}
