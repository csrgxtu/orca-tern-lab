import type { Nodes, Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { remarkChatMath } from '../../../../../shared/markdown/chat-markdown-math'
import {
  MARKDOWN_CLOSING_FENCE,
  remarkMarkdownClosingFence
} from '../../../components/comment-markdown/comment-markdown-code-fence'
import { allowedTernWebUrl } from './tern-lab-web-policy'

const parser = unified()
  .use(remarkParse)
  .use(remarkChatMath)
  .use(remarkMarkdownClosingFence)
  .freeze()
const MAX_REPLY = 32 * 1024
const MAX_TEXT = 4096
const MAX_NODES = 8
const MAX_WIRE_BYTES = 32 * 1024 // One atomic frame, below the 1.0.1 default 64 KiB APC limit.

type Graphic =
  | { k: 'md'; p: { text: string; run: false } }
  | { k: 'math'; p: { text: string; display: boolean } }
  | { k: 'web'; p: { url: string; title: string; h: 180 } }

// Tern 1.0.1 draws a Mermaid fence in md, not a `mermaid` kind. Re-fence the
// isolated body (not the surrounding reply) so even a literal ``` stays inside.
function mermaid(body: string): Graphic {
  let width = 3
  for (const match of body.matchAll(/`{3,}/g)) {
    width = Math.max(width, match[0].length + 1)
  }
  const fence = '`'.repeat(width)
  return { k: 'md', p: { text: `${fence}mermaid\n${body}\n${fence}`, run: false } }
}

function collect(source: string, tree: Root, origins: readonly string[]): Graphic[] {
  const graphics: Graphic[] = []
  const lines = source.split('\n')
  const web = (value: string) => {
    const url = value.length <= MAX_TEXT && allowedTernWebUrl(value, origins)
    if (url && url.length <= MAX_TEXT) {
      graphics.push({ k: 'web', p: { url, title: url, h: 180 } })
    }
  }
  function addMath(text: string, display: boolean): void {
    // Tern 1.0.1's media::math_source wraps text in a $$ block or a \\(…\\)
    // span before parsing Markdown. A formula must not terminate that wrapper.
    if (display ? /^[ \t]*\$\$[ \t]*$/m.test(text) : text.includes('\\)') || text.includes('`')) {
      return
    }
    graphics.push({ k: 'math', p: { text, display } })
  }
  function visit(node: Nodes, allowWeb: boolean): void {
    if (graphics.length > MAX_NODES) {
      return
    }
    switch (node.type) {
      case 'root':
      case 'list':
      case 'listItem':
        for (const child of node.children) {
          visit(child, allowWeb)
        }
        break
      case 'strong':
      case 'emphasis':
      case 'heading':
      case 'paragraph': {
        // Be conservative about prose quoting an example, including inline HTML
        // (<q>, <code>, etc.). CommonMark blockquotes are never traversed at all.
        const plain = !node.children.some(
          (child) =>
            child.type === 'html' || (child.type === 'text' && /["“”‘]|(?:^|\s)'/.test(child.value))
        )
        for (const child of node.children) {
          visit(child, allowWeb && plain)
        }
        break
      }
      case 'link': {
        const start = node.position?.start.offset
        // Only explicit named links, not angle autolinks in ordinary prose or image links.
        if (
          allowWeb &&
          start !== undefined &&
          source[start] === '[' &&
          node.children.some((child) => child.type === 'text' && child.value.trim())
        ) {
          web(node.url)
        }
        break
      }
      case 'text': {
        if (!allowWeb || !node.position || !node.value.includes('://')) {
          break
        }
        // Match a whole authored line, not a substring adjacent to a code span.
        // Inspect it only when it lies wholly inside this Markdown text token.
        const { start, end } = node.position
        for (let n = start.line; n <= end.line && graphics.length <= MAX_NODES; n++) {
          const line = lines[n - 1]
          const m = /^ {0,3}(?:webpage:[ \t]+)?(https?:\/\/[^\s<>"'`]+)[ \t]*$/i.exec(line)
          if (
            m &&
            (n !== start.line || start.column - 1 <= line.indexOf(m[1])) &&
            (n !== end.line || end.column - 1 >= line.trimEnd().length)
          ) {
            web(m[1])
          }
        }
        break
      }
      case 'inlineMath': {
        if (!node.data?.mathComplete || !node.value.trim() || node.value.length > MAX_TEXT) {
          break
        }
        const display = node.data.mathDisplay === true
        const authored = node.data.mathSource ?? ''
        // Tern's single dollars do not span lines; dollar bodies do not stand
        // for adjacent prose words. The chat tokenizer already excludes prices.
        if (
          authored.startsWith('$') &&
          (authored.startsWith('$$$') ||
            (!display && node.value.includes('\n')) ||
            (!node.value.includes('\\') &&
              /(?:^|\s)\p{L}{2,}\s+\p{L}{2,}(?:\s|$)/u.test(node.value)))
        ) {
          break
        }
        addMath(node.value, display)
        break
      }
      case 'code': {
        if (
          node.data?.hProperties?.[MARKDOWN_CLOSING_FENCE] !== 'true' ||
          !node.value.trim() ||
          node.value.length > MAX_TEXT
        ) {
          break
        }
        const lang = node.lang?.toLowerCase()
        if (lang === 'mermaid') {
          graphics.push(mermaid(node.value))
        }
        if (
          lang === 'math' ||
          ((lang === 'tex' || lang === 'latex') &&
            /[=^_+*/-]|\\[a-z]+/.test(node.value) &&
            !/\\(?:documentclass|usepackage|section|begin\{(?:document|tikzpicture)\})/.test(
              node.value
            ))
        ) {
          addMath(node.value, true)
        }
        break
      }
      // Code spans, examples in blockquotes, HTML, images and link definitions
      // are opaque. In particular, never rescan the contents of an unknown fence.
    }
  }
  visit(tree, origins.length > 0)
  return graphics
}

function frame(verb: 'o' | 'f' | 'x', body: object): string {
  // JSON.stringify escapes C0 but not C1. ASCII-only JSON also avoids any
  // Unicode character's UTF-8 continuation byte being mistaken for 8-bit ST.
  const json = JSON.stringify(body).replace(
    /[^\x20-\x7e]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  return `\x1b_tsp;${verb};${json}\x1b\\`
}

/**
 * Return a visual side event only. Send the bytes to the Tern surface, never the PTY.
 * One completed Markdown reply (with http://127.0.0.1:4173 explicitly allowed):
 *
 * ```mermaid
 * flowchart LR
 *   Samples --> Successes
 * ```
 *
 * The success rate is $$p = \frac{3}{4}$$.
 *
 * [Live results](http://127.0.0.1:4173/results)
 *
 * A standalone `webpage: URL` or bare URL line also requests a web node.
 */
export function buildTernReplyGraphics(
  markdown: string,
  surfaceId: string,
  webOrigins: readonly string[]
): Uint8Array | null {
  if (
    typeof markdown !== 'string' ||
    markdown.length > MAX_REPLY ||
    typeof surfaceId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(surfaceId) ||
    surfaceId === 'main' ||
    !/(?:`{3}|~{3}|\$|\\[[(]|https?:\/\/)/i.test(markdown) ||
    // oxlint-disable-next-line no-control-regex -- refuse terminal controls before framing Markdown as a TSP document.
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(markdown) ||
    !markdown.isWellFormed()
  ) {
    return null
  }
  const source = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let graphics: Graphic[]
  try {
    graphics = collect(source, parser.parse(source), webOrigins)
  } catch (error) {
    // Pathological nesting may exceed the parser's stack even in a short reply.
    if (error instanceof RangeError) {
      return null
    }
    throw error
  }
  if (!graphics.length || graphics.length > MAX_NODES) {
    return null
  }
  const c = graphics.map((node, i) => ({ id: `g.${i}`, ...node }))
  const root = { id: 'main', k: 'col', c }
  const wire =
    frame('o', { id: surfaceId, mode: 'flow', listen: false }) +
    frame('f', { sf: surfaceId, s: 1, ops: [['add', 'main', surfaceId, null, root]] }) +
    frame('x', { id: surfaceId, keep: true })
  return wire.length <= MAX_WIRE_BYTES ? new TextEncoder().encode(wire) : null
}
