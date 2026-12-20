import type { Palette } from './theme.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const svg = <K extends keyof SVGElementTagNameMap>(tag: K) => document.createElementNS(SVG_NS, tag)

const usable = (rects: DOMRectList | DOMRect[]) =>
  Array.from(rects).filter((r) => r.width > 0.5 && r.height > 0.5)

/** Search hit: tonal fill + 2px accent underline (prototype `.page mark.hit`). */
export function drawHit(rects: DOMRectList, options?: Record<string, unknown>): SVGElement {
  const p = options?.palette as Palette
  const g = svg('g')
  const fill = svg('g')
  fill.setAttribute('fill', p.tonal)
  fill.style.mixBlendMode = p.blend
  const line = svg('g')
  line.setAttribute('fill', p.accent)
  for (const r of usable(rects)) {
    const bg = svg('rect')
    bg.setAttribute('x', String(r.left - 2))
    bg.setAttribute('y', String(r.top - 1))
    bg.setAttribute('width', String(r.width + 4))
    bg.setAttribute('height', String(r.height + 2))
    bg.setAttribute('rx', '3')
    fill.append(bg)
    const u = svg('rect')
    u.setAttribute('x', String(r.left))
    u.setAttribute('y', String(r.bottom - 2))
    u.setAttribute('width', String(r.width))
    u.setAttribute('height', '2')
    u.setAttribute('rx', '1')
    line.append(u)
  }
  g.append(fill, line)
  return g
}

/**
 * Saved-place mark: a 3px accent rule in the left margin, spanning the lines of the
 * last-read sentence (prototype `.ra-rule` / `data-place`).
 */
export function drawPlace(rects: DOMRectList, options?: Record<string, unknown>): SVGElement {
  const p = options?.palette as Palette
  const textLeft = options?.textLeft as number
  const list = usable(rects)
  const g = svg('g')
  if (!list.length) return g
  const top = Math.min(...list.map((r) => r.top))
  const bottom = Math.max(...list.map((r) => r.bottom))
  const line = (options?.lineHeight as number) ?? 28
  // Expand to whole line boxes (text rects are shorter than the 28px line).
  const pad = Math.max(0, (line - (list[0]?.height ?? line)) / 2)
  const rule = svg('rect')
  rule.setAttribute('x', String(textLeft - 14))
  rule.setAttribute('y', String(top - pad + 2))
  rule.setAttribute('width', '3')
  rule.setAttribute('height', String(Math.max(8, bottom - top + pad * 2 - 4)))
  rule.setAttribute('rx', '1.5')
  rule.setAttribute('fill', p.accent)
  g.append(rule)
  return g
}

const BLOCKS = 'p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, div, td, figcaption'

/** Text nodes of an element, in order. */
function textNodes(root: Node): Text[] {
  const out: Text[] = []
  const doc = root.ownerDocument ?? (root as Document)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text)
  return out
}

/** The sentence around a point (falls back to the whole block). */
export function sentenceRangeAt(point: Range): Range | null {
  const doc = point.startContainer.ownerDocument
  if (!doc) return null
  const startEl =
    point.startContainer.nodeType === Node.ELEMENT_NODE
      ? (point.startContainer as Element).childNodes[point.startOffset] ?? point.startContainer
      : point.startContainer
  const el = (startEl.nodeType === Node.ELEMENT_NODE ? (startEl as Element) : startEl.parentElement)
  const block = el?.closest(BLOCKS)
  if (!block) return null
  const nodes = textNodes(block)
  if (!nodes.length) return null
  const text = nodes.map((n) => n.data).join('')
  // Offset of the point within the block's text.
  let offset = 0
  const pointNode = point.startContainer
  if (pointNode.nodeType === Node.TEXT_NODE) {
    for (const n of nodes) {
      if (n === pointNode) {
        offset += point.startOffset
        break
      }
      offset += n.data.length
    }
  } else {
    // Element boundary: count text before the first text node inside/after it.
    const pre = doc.createRange()
    pre.setStart(block, 0)
    pre.setEnd(point.startContainer, point.startOffset)
    offset = pre.toString().length
  }
  let from = 0
  let to = text.length
  const Seg = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  if (Seg) {
    const lang = doc.documentElement.lang || 'en'
    let seg: Intl.Segmenter
    try {
      seg = new Seg(lang, { granularity: 'sentence' })
    } catch {
      seg = new Seg('en', { granularity: 'sentence' })
    }
    // Source line breaks are not sentence breaks (UAX #29 treats LF as a paragraph separator);
    // replace them one-for-one so offsets stay valid.
    for (const s of seg.segment(text.replace(/[\n\r\u2028\u2029\t]/g, ' '))) {
      if (offset >= s.index && offset < s.index + s.segment.length) {
        from = s.index
        to = s.index + s.segment.trimEnd().length
        break
      }
    }
  }
  // Skip leading whitespace so the first rect is on the right line.
  while (from < to && /\s/.test(text[from] ?? '')) from++
  const locate = (pos: number, end: boolean): [Text, number] => {
    let acc = 0
    for (const n of nodes) {
      const len = n.data.length
      if (pos < acc + len || (end && pos === acc + len)) return [n, pos - acc]
      acc += len
    }
    const last = nodes[nodes.length - 1]!
    return [last, last.data.length]
  }
  const range = doc.createRange()
  const [sn, so] = locate(from, false)
  const [en, eo] = locate(to, true)
  range.setStart(sn, so)
  range.setEnd(en, eo)
  return range
}

/** Left edge of the text column in the section document (iframe coordinates). */
export function textLeftOf(doc: Document): number {
  const body = doc.body
  const cs = doc.defaultView?.getComputedStyle(body)
  const r = body.getBoundingClientRect()
  return r.left + parseFloat(cs?.paddingLeft ?? '0')
}
