/**
 * The tests of files in a bucket against a real S3-compatible server in place of the stand-in (fake-s3.ts), for
 * trying a change by hand:
 *
 *   podman run --rm -p 127.0.0.1:59411:9000 -e MINIO_ROOT_USER=testkey -e MINIO_ROOT_PASSWORD=testsecret123 \
 *     cgr.dev/chainguard/minio server /data
 *   CARREL_TEST_S3=http://testkey:testsecret123@127.0.0.1:59411 vp test run test/access-added-bucket.test.ts
 *
 * It makes a bucket of its own and empties it between tests, so it only takes a server on this computer: never
 * point it at a bucket that holds anything.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { S3Config } from '../src/config.js';

/** Asks the server from a process of its own, so that a test can look into the bucket without waiting. */
const ASK = `
  import { AwsClient } from 'aws4fetch';
  const [what, endpoint, bucket, accessKeyId, secretAccessKey] = process.argv.slice(1);
  const aws = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'us-east-1' });
  const at = (key = '', query = '') =>
    endpoint + '/' + bucket + (key && '/' + key.split('/').map(encodeURIComponent).join('/')) + query;
  const ok = async (res) => {
    if (!res.ok) throw new Error(res.status + ' ' + (await res.text()).slice(0, 200));
    return res;
  };
  if (what === 'make') await ok(await aws.fetch(at(), { method: 'PUT' }));
  const keys = [];
  for (let token = ''; what !== 'make'; ) {
    const more = token && '&continuation-token=' + encodeURIComponent(token);
    const xml = await (await ok(await aws.fetch(at('', '?list-type=2' + more)))).text();
    for (const m of xml.matchAll(/<Key>([^<]*)<\\/Key>/g))
      keys.push(m[1].replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&apos;', "'"));
    token = /<NextContinuationToken>([^<]*)</.exec(xml)?.[1] ?? '';
    if (!token) break;
  }
  const out = {};
  for (const key of keys) {
    if (what === 'clear') await ok(await aws.fetch(at(key), { method: 'DELETE' }));
    else out[key] = Buffer.from(await (await ok(await aws.fetch(at(key)))).arrayBuffer()).toString('base64');
  }
  process.stdout.write(JSON.stringify(out));
`;

export class RealS3 {
  private readonly endpoint: string;
  private readonly key: string;
  private readonly secret: string;
  private readonly bucket = `carrel-test-${randomUUID().slice(0, 8)}`;
  /** (The stand-in has a server to close.) */
  server = { close: () => this.ask('clear') };

  constructor(url: string) {
    const u = new URL(url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
      throw new Error(
        'CARREL_TEST_S3 must be a server on this computer: the tests empty its bucket.',
      );
    this.endpoint = u.origin;
    this.key = decodeURIComponent(u.username);
    this.secret = decodeURIComponent(u.password);
  }

  private ask(what: 'make' | 'list' | 'clear'): Record<string, string> {
    const args = [what, this.endpoint, this.bucket, this.key, this.secret];
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', ASK, ...args], {
      maxBuffer: 256 * 1024 * 1024,
    });
    return JSON.parse(out.toString()) as Record<string, string>;
  }

  async start() {
    this.ask('make');
  }

  /** What is in the bucket right now, by the path the stand-in would know it by. */
  get objects(): Map<string, Buffer> {
    const now = new Map(
      Object.entries(this.ask('list')).map(([k, v]) => [
        `/${this.bucket}/${k}`,
        Buffer.from(v, 'base64'),
      ]),
    );
    now.clear = () => void this.ask('clear');
    return now;
  }

  config(): S3Config {
    return {
      endpoint: this.endpoint,
      bucket: this.bucket,
      region: 'us-east-1',
      accessKeyId: this.key,
      secretAccessKey: this.secret,
      prefix: 'carrel/',
      pathStyle: true,
    };
  }
}
