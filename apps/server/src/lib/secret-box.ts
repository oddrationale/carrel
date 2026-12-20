/**
 * Encrypts small secrets (the OpenRouter key) for storage in the settings table:
 * AES-256-GCM with a key derived from SESSION_SECRET via HKDF-SHA256.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export interface SealedSecret {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

function keyFor(secret: string, purpose: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret, 'utf8'),
      Buffer.from('carrel-secret-box'),
      Buffer.from(purpose),
      32,
    ),
  );
}

export function seal(secret: string, purpose: string, plaintext: string): SealedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret, purpose), iv);
  cipher.setAAD(Buffer.from(purpose));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

/** Returns null when the box can't be opened (e.g. SESSION_SECRET changed). */
export function open(secret: string, purpose: string, box: SealedSecret): string | null {
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      keyFor(secret, purpose),
      Buffer.from(box.iv, 'base64'),
    );
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(box.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

export function isSealed(v: unknown): v is SealedSecret {
  return (
    !!v &&
    typeof v === 'object' &&
    (v as SealedSecret).v === 1 &&
    typeof (v as SealedSecret).data === 'string'
  );
}
