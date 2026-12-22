import { Fragment, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { remarkCommentGfm } from '../../../../../shared/comment-markdown-parse-plugins'
import { remarkChatMath } from '../../../../../shared/markdown/chat-markdown-math'
import {
  MARKDOWN_CLOSING_FENCE,
  remarkMarkdownClosingFence
} from '../../../components/comment-markdown/comment-markdown-code-fence'
import {
  indexNotebookAttachments,
  KiroNotebookSheet,
  NotebookImage,
  type NotebookAttachments
} from './kiro-notebook-attachments'
import { KiroNotebookHtmlPreview, KiroNotebookWebPreview } from './kiro-notebook-preview'
import { KiroNotebookMath, KiroNotebookMermaid } from './kiro-notebook-rich'
import { allowedTernWebUrl, getTernWebOrigins } from './tern-lab-web-policy'
import './kiro-notebook-content.css'

const parser = unified()
  .use(remarkParse)
  .use(remarkCommentGfm, { singleTilde: false })
  .use(remarkChatMath)
  .use(remarkMarkdownClosingFence)
  .freeze()

type Parent = Extract<Nodes, { children: Nodes[] }>

const quoteClosers: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』' }

function hasWebLabel(node: Nodes): boolean {
  if (node.type === 'text') {
    return Boolean(node.value.trim())
  }
  return (
    (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete') &&
    node.children.some(hasWebLabel)
  )
}

// Only the owning host can decide whether a local file is authorized. This independent
// check ensures that an index entry can never turn a non-file node into an attachment.
function localExtension(url: string | undefined): string | undefined {
  if (!url) {
    return undefined
  }
  try {
    const path = decodeURIComponent(url)
    if (/^[a-z][a-z\d+.-]*:|^\/\/|[\\\p{Cc}]/iu.test(path)) {
      return undefined
    }
    return /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase()
  } catch {
    return undefined
  }
}

// Quotes may surround a Markdown node without belonging to it. Track them in authored
// inline order (including nested emphasis); don't reject a later image after a closed quote.
function markQuoted(node: Parent, blocked: WeakSet<Nodes>): void {
  let closer = ''
  function scan(container: Parent): void {
    const html = container.children.some((child) => child.type === 'html')
    for (const child of container.children) {
      if (html || closer) {
        blocked.add(child)
      }
      if (child.type === 'emphasis' || child.type === 'strong' || child.type === 'delete') {
        scan(child)
      } else if (child.type === 'text') {
        for (const match of child.value.matchAll(/["'“”‘’「」『』]/g)) {
          const mark = match[0]
          if (
            (mark === "'" || mark === '’') &&
            /[\p{L}\p{N}]/u.test(child.value[match.index - 1] ?? '') &&
            /[\p{L}\p{N}]/u.test(child.value[match.index + 1] ?? '')
          ) {
            continue
          }
          if (closer) {
            if (mark === closer) {
              closer = ''
            }
          } else if (quoteClosers[mark]) {
            closer = quoteClosers[mark]
          } else if (
            mark === '"' ||
            (mark === "'" && !/[\p{L}\p{N}]/u.test(child.value[match.index - 1] ?? ''))
          ) {
            closer = mark
          }
        }
      }
    }
  }
  scan(node)
}

function renderReply(markdown: string, assets: NotebookAttachments): ReactNode {
  // Micromark omits an initial BOM from offsets. Keep all other UTF-16 units, including CRLF.
  const source = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown
  const tree = parser.parse(source)
  const lines = source.split(/\r\n?|\n/)
  const origins = getTernWebOrigins(import.meta.env.VITE_ORCA_TERN_WEB_ORIGINS, location.origin)
  const definitions = new Map<string, string | undefined>()
  const blocked = new WeakSet<Nodes>()
  function index(node: Nodes, quoted: boolean): void {
    if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, quoted ? undefined : node.url)
    }
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
      markQuoted(node, blocked)
    }
    if ('children' in node) {
      for (const child of node.children) {
        index(child, quoted || node.type === 'blockquote')
      }
    }
  }
  index(tree, false)

  function children(parent: Parent, rich: boolean): ReactNode {
    return parent.children.map((child, i) => (
      <Fragment key={i}>{render(child, rich && !blocked.has(child))}</Fragment>
    ))
  }

  // There is deliberately no generic tag/attribute passthrough. In particular neither
  // Markdown links nor raw HTML ever become an href, src, srcset, handler or webview.
  function render(node: Nodes, rich: boolean): ReactNode {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    switch (node.type) {
      case 'root':
        return children(node, rich)
      case 'paragraph':
        return <div role="paragraph">{children(node, rich)}</div>
      case 'heading':
        return createElement(`h${node.depth}`, null, children(node, rich))
      case 'text':
      case 'html':
        return node.value
      case 'break':
        return <br />
      case 'thematicBreak':
        return <hr />
      case 'emphasis':
        return <em>{children(node, rich)}</em>
      case 'strong':
        return <strong>{children(node, rich)}</strong>
      case 'delete':
        return <del>{children(node, rich)}</del>
      case 'blockquote':
        return <blockquote>{children(node, false)}</blockquote>
      case 'list':
        return node.ordered ? (
          <ol start={node.start ?? undefined}>{children(node, rich)}</ol>
        ) : (
          <ul>{children(node, rich)}</ul>
        )
      case 'listItem':
        return (
          <li>
            {typeof node.checked === 'boolean' && (
              <input type="checkbox" checked={node.checked} disabled />
            )}
            {children(node, rich)}
          </li>
        )
      case 'table': {
        const [head, ...body] = node.children
        return (
          <div className="kiro-notebook-table-scroll">
            <table>
              {head && (
                <thead>
                  <tr>
                    {head.children.map((cell, i) => (
                      <th scope="col" key={i}>
                        {children(cell, rich)}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {body.map((row, i) => (
                  <tr key={i}>
                    {row.children.map((cell, j) => (
                      <td key={j}>{children(cell, rich)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      case 'inlineCode':
        return <code>{node.value}</code>
      case 'inlineMath':
        return rich && node.data?.mathComplete && node.value.trim() ? (
          <KiroNotebookMath source={node.value} display={node.data.mathDisplay === true} />
        ) : (
          (node.data?.mathSource ?? node.value)
        )
      case 'code': {
        const language = node.lang?.toLowerCase()
        if (
          rich &&
          node.data?.hProperties?.[MARKDOWN_CLOSING_FENCE] === 'true' &&
          node.value.trim()
        ) {
          if (language === 'mermaid') {
            return <KiroNotebookMermaid source={node.value} />
          }
          if (
            language === 'math' ||
            ((language === 'tex' || language === 'latex') &&
              !/\\(?:documentclass|usepackage|begin\{(?:document|tikzpicture)\})/.test(node.value))
          ) {
            return <KiroNotebookMath source={node.value} display />
          }
        }
        return (
          <pre>
            <code>{node.value}</code>
          </pre>
        )
      }
      case 'image':
      case 'imageReference': {
        const url = node.type === 'image' ? node.url : definitions.get(node.identifier)
        const asset = rich && localExtension(url) === 'png' ? assets.at(node) : undefined
        const alt = node.alt || url || 'Reply image'
        if (asset && 'png' in asset && start !== undefined && end !== undefined) {
          return (
            <NotebookImage
              image={asset}
              url={assets.pngUrl(asset)}
              alt={alt}
              start={start}
              end={end}
            />
          )
        }
        return (
          <span className="kiro-notebook-unavailable" title={url}>
            Image unavailable: {alt}
          </span>
        )
      }
      case 'link':
      case 'linkReference': {
        const url = node.type === 'link' ? node.url : definitions.get(node.identifier)
        const asset = rich ? assets.at(node) : undefined
        const ext = localExtension(url)
        const label = children(node, rich)
        if (asset && 'kind' in asset) {
          if (asset.kind === 'html' && ext === 'html') {
            return (
              <>
                {label}
                <KiroNotebookHtmlPreview html={asset.html} name={asset.name} />
              </>
            )
          }
          if (asset.kind === 'sheet' && ext === 'xlsx') {
            return (
              <>
                {label}
                <KiroNotebookSheet file={asset} />
              </>
            )
          }
        }
        if (rich && url && start !== undefined && end !== undefined && origins.length) {
          const named = source[start] === '[' && node.children.some(hasWebLabel)
          const line = lines[node.position!.start.line - 1]
          const standalone = /^ {0,3}(?:webpage:[ \t]+)?(https?:\/\/[^\s<>"'`]+)[ \t]*$/i.exec(
            line
          )?.[1]
          if (named || (standalone && standalone === source.slice(start, end))) {
            const allowed = allowedTernWebUrl(url, origins)
            if (allowed) {
              return (
                <>
                  {named && label}
                  <KiroNotebookWebPreview url={allowed} />
                </>
              )
            }
          }
        }
        return <span title={url}>{label}</span>
      }
      case 'definition':
        return null
      // Unknown extensions stay visible and inert; never rescan their source for output.
      default:
        return start !== undefined && end !== undefined ? source.slice(start, end) : null
    }
  }
  return render(tree, true)
}

/** Mount exactly one assistant cell. The caller owns chronology, the prompt and eviction. */
export function mountKiroNotebookContent(host: HTMLElement, reply: LocalKiroGraphics): () => void {
  const assets = indexNotebookAttachments(reply)
  const root = createRoot(host)
  let content: ReactNode
  try {
    content = renderReply(reply.markdown, assets)
  } catch {
    assets.dispose()
    content = <pre>{reply.markdown}</pre>
  }
  root.render(<div data-kiro-notebook-content="">{content}</div>)
  let mounted = true
  return () => {
    if (!mounted) {
      return
    }
    mounted = false
    try {
      root.unmount()
    } finally {
      assets.dispose()
    }
  }
}
