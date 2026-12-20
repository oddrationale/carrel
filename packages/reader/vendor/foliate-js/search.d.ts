// [carrel] Partial type declarations. Not part of upstream foliate-js.
import type { FoliateSearchExcerpt } from './view.js'
export type TextWalker = (...args: never[]) => unknown
export function searchMatcher(
  textWalker: TextWalker,
  opts: { defaultLocale?: string; matchCase?: boolean; matchDiacritics?: boolean; matchWholeWords?: boolean },
): (doc: Document, query: string) => Generator<{ range: Range; excerpt: FoliateSearchExcerpt }>
