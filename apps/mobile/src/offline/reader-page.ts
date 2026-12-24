import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { EncodingType, readAsStringAsync } from 'expo-file-system/legacy';

/**
 * The reader for books on the phone: the same page as the server's, as a part of the app, so that it fits the
 * app also when the server is older or newer. How it stays apart from everything else: the README of
 * packages/reader, "The page in the app".
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PAGE = require('@carrel/reader/phone/reader.html') as number;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFJS = require('@carrel/reader/phone/pdfjs.bin') as number;

/** Where the page thinks it is. Nothing is there, and nobody can have this name (RFC 2606). */
export const PHONE_READER = 'https://reader.carrel.invalid/reader/';

/** What it may ask for at once. It asks for less. */
const MOST = 4 * 1024 * 1024;

export interface PhoneReader {
  html: string;
  /** Where PDF.js is, which the page asks for when it shows a PDF. */
  pdfjs: string;
}

let loading: Promise<PhoneReader> | undefined;

const localUri = async (module: number) => {
  const asset = await Asset.fromModule(module).downloadAsync();
  if (!asset.localUri) throw new Error('The reader isn’t in the app.');
  return asset.localUri;
};

export function loadPhoneReader(): Promise<PhoneReader> {
  loading ??= (async () => {
    const [page, pdfjs] = await Promise.all([localUri(PAGE), localUri(PDFJS)]);
    return { html: await new File(page).text(), pdfjs };
  })();
  loading.catch(() => (loading = undefined));
  return loading;
}

/** The page asks for a piece of one of two files, by these names. It can't name any other. */
export async function answerReader(
  msg: { [k: string]: unknown },
  files: { book: string; pdfjs: string },
): Promise<string> {
  const { id, file, begin, end } = msg;
  let answer: { id: unknown; data?: string; failed?: true } = { id, failed: true };
  const uri = file === 'book' ? files.book : file === 'pdfjs' ? files.pdfjs : undefined;
  const length = Number(end) - Number(begin);
  if (
    uri &&
    Number.isSafeInteger(begin) &&
    (begin as number) >= 0 &&
    length > 0 &&
    length <= MOST
  ) {
    try {
      const data = await readAsStringAsync(uri, {
        encoding: EncodingType.Base64,
        position: begin as number,
        length,
      });
      answer = { id, data };
    } catch {
      // The page says that the book can't be read.
    }
  }
  return `window.carrelPhone && window.carrelPhone.receive(${JSON.stringify(answer)});true;`;
}
