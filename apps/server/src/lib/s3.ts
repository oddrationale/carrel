/**
 * Minimal S3-compatible bucket client for backup copies (AWS S3, Backblaze B2, Cloudflare R2, MinIO):
 * upload a file (one PUT, or a multipart upload for big files) and delete an object.
 */
import { open, stat } from 'node:fs/promises';
import { AwsClient } from 'aws4fetch';
import type { S3Config } from '../config.js';

/** Files up to this size go up in one PUT; bigger ones in parts of this size. */
export const PART_BYTES = 64 * 1024 * 1024;

export class Bucket {
  private aws: AwsClient;

  constructor(
    private cfg: S3Config,
    private partBytes = PART_BYTES,
  ) {
    this.aws = new AwsClient({
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      service: 's3',
      region: cfg.region,
      retries: 3,
    });
  }

  key(name: string): string {
    return `${this.cfg.prefix}${name}`;
  }

  url(key: string, query = ''): string {
    const path = key.split('/').map(encodeURIComponent).join('/');
    const base = this.cfg.pathStyle
      ? `${this.cfg.endpoint}/${encodeURIComponent(this.cfg.bucket)}`
      : this.cfg.endpoint.replace('://', `://${this.cfg.bucket}.`);
    return `${base}/${path}${query}`;
  }

  private async call(method: string, url: string, body?: Uint8Array | string) {
    const res = await this.aws.fetch(url, { method, ...(body !== undefined ? { body } : {}) });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      throw new Error(
        `The bucket answered ${res.status}${code ? ` (${code})` : ''} to ${method} ${new URL(url).pathname}`,
      );
    }
    return res;
  }

  /** Upload a local file to `key`. */
  async upload(key: string, file: string): Promise<void> {
    const { size } = await stat(file);
    const fh = await open(file, 'r');
    try {
      const read = async (offset: number, length: number) => {
        const buf = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await fh.read(buf, got, length - got, offset + got);
          if (!bytesRead) break;
          got += bytesRead;
        }
        return new Uint8Array(buf.buffer, buf.byteOffset, got);
      };
      if (size <= this.partBytes) {
        await this.call('PUT', this.url(key), await read(0, size));
        return;
      }
      const started = await this.call('POST', this.url(key, '?uploads'));
      const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await started.text())?.[1];
      if (!uploadId) throw new Error('The bucket did not start a multipart upload.');
      const q = (extra: string) => `?${extra}uploadId=${encodeURIComponent(uploadId)}`;
      try {
        const parts: string[] = [];
        for (let offset = 0, n = 1; offset < size; offset += this.partBytes, n++) {
          const chunk = await read(offset, Math.min(this.partBytes, size - offset));
          const res = await this.call('PUT', this.url(key, q(`partNumber=${n}&`)), chunk);
          const etag = res.headers.get('etag');
          if (!etag) throw new Error('The bucket did not return an ETag for a part.');
          parts.push(`<Part><PartNumber>${n}</PartNumber><ETag>${etag}</ETag></Part>`);
        }
        await this.call(
          'POST',
          this.url(key, q('')),
          `<CompleteMultipartUpload>${parts.join('')}</CompleteMultipartUpload>`,
        );
      } catch (e) {
        await this.call('DELETE', this.url(key, q(''))).catch(() => {});
        throw e;
      }
    } finally {
      await fh.close();
    }
  }

  async remove(key: string): Promise<void> {
    await this.call('DELETE', this.url(key));
  }
}
