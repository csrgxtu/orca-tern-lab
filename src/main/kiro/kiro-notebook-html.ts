import type { Nodes } from 'hast'
import { fromHtmlIsomorphic } from 'hast-util-from-html-isomorphic'

export const HTML_LIMIT = 256 * 1024
const structural =
  /^(?:article|section|main|header|footer|nav|aside|div|span|h[1-6]|p|blockquote|pre|code|strong|b|em|i|u|s|del|ins|small|sub|sup|mark|kbd|samp|ul|ol|li|dl|dt|dd|figure|figcaption|table|caption|thead|tbody|tfoot|tr|th|td|details|summary|button)$/
const discard =
  /^(?:head|style|script|template|noscript|iframe|object|embed|svg|math|canvas|video|audio)$/

/** Re-emit structure and escaped text only; never give the renderer the original document. */
export function snapshotKiroHtml(bytes: Buffer): string | null {
  if (bytes.length > HTML_LIMIT) {
    return null
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (source.includes('\0') || !/<[a-z!]/i.test(source)) {
    return null
  }
  // Large attribute lists are disproportionate work for a structural preview.
  let markup = 0
  let assignments = 0
  for (const char of source) {
    if ((char === '<' && ++markup > 4096) || (char === '=' && ++assignments > 4096)) {
      return null
    }
  }
  const tree = fromHtmlIsomorphic(source)
  const chunks: string[] = []
  let visible = false
  function emit(node: Nodes, depth: number): void {
    if (depth > 96) {
      throw new Error('HTML is too deeply nested')
    }
    if (node.type === 'text') {
      visible ||= /\S/.test(node.value)
      chunks.push(node.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
      return
    }
    if (node.type !== 'element' && node.type !== 'root') {
      return
    }
    const tag = node.type === 'element' ? node.tagName : ''
    if (discard.test(tag)) {
      return
    }
    if (tag === 'br' || tag === 'hr') {
      chunks.push(`<${tag}>`)
      return
    }
    const keep = structural.test(tag)
    if (keep && node.type === 'element') {
      const flags =
        tag === 'button' ? ' disabled' : tag === 'details' && node.properties.open ? ' open' : ''
      chunks.push(`<${tag}${flags}>`)
    }
    for (const child of node.children) {
      emit(child, depth + 1)
    }
    if (keep) {
      chunks.push(`</${tag}>`)
    }
  }
  emit(tree, 0)
  const html = chunks.join('')
  return visible && Buffer.byteLength(html) <= HTML_LIMIT ? html : null
}
