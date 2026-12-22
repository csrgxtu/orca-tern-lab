import { allowedTernWebUrl, getTernWebOrigins } from './tern-lab-web-policy'

const structuralTag =
  /^(?:article|section|main|header|footer|nav|aside|div|span|h[1-6]|p|blockquote|pre|code|strong|b|em|i|u|s|del|ins|small|sub|sup|mark|kbd|samp|ul|ol|li|dl|dt|dd|figure|figcaption|table|caption|thead|tbody|tfoot|tr|th|td|details|summary|button|br|hr)$/

const maxHtmlBytes = 256 * 1024
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function notebookWebTarget(url: string): URL | null {
  if (
    url.length > 4096 ||
    typeof URL.parse !== 'function' ||
    typeof HTMLIFrameElement === 'undefined' ||
    !('credentialless' in HTMLIFrameElement.prototype)
  ) {
    return null
  }
  const origins = getTernWebOrigins(import.meta.env.VITE_ORCA_TERN_WEB_ORIGINS, location.origin)
  const href = allowedTernWebUrl(url, origins)
  return href && href.length <= 4096 ? new URL(href) : null
}

export type NotebookFrameDocument = { srcDoc: string; sandbox: '' | 'allow-scripts' }

function documentHead(policy: string): string {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; ${policy}"><meta name="referrer" content="no-referrer">`
}

export function buildNotebookWebDocument(url: string): NotebookFrameDocument | null {
  const target = notebookWebTarget(url)
  if (!target) {
    return null
  }
  // The *embedding document's* frame-src applies to the fetch and redirects.
  // An allowlist check on iframe.src alone does not enforce that boundary.
  return {
    sandbox: 'allow-scripts',
    srcDoc:
      `${documentHead(
        `frame-src ${target.origin}; style-src 'unsafe-inline'`
      )}<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style>` +
      `<iframe sandbox="allow-scripts" credentialless referrerpolicy="no-referrer" title="Web preview: ${target.origin}" src="${escapeHtml(target.href)}"></iframe>`
  }
}

export function buildNotebookHtmlDocument(html: string): NotebookFrameDocument | null {
  if (!html || html.length > maxHtmlBytes || new TextEncoder().encode(html).length > maxHtmlBytes) {
    return null
  }
  // Template contents have an inert owner document. Never adopt these nodes, or
  // parse the input in a browsing context where resource loads could start.
  const template = document.createElement('template')
  template.innerHTML = html
  const parts: string[] = []
  let hasText = false
  function copyChildren(parent: ParentNode, depth: number): boolean {
    if (depth > 128) {
      return false
    }
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? ''
        hasText ||= /\S/.test(text)
        parts.push(escapeHtml(text))
        continue
      }
      if (!(node instanceof Element) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        continue
      }
      const tag = node.localName
      if (tag === 'html' || tag === 'body' || tag === 'a') {
        if (!copyChildren(node, depth + 1)) {
          return false
        }
        continue
      }
      if (!structuralTag.test(tag)) {
        continue
      }
      let attrs = ''
      if (tag === 'button') {
        attrs = ' type="button" disabled'
      } else if (tag === 'details' && node.hasAttribute('open')) {
        attrs = ' open'
      }
      parts.push(`<${tag}${attrs}>`)
      if (tag === 'br' || tag === 'hr') {
        continue
      }
      if (!copyChildren(node, depth + 1)) {
        return false
      }
      parts.push(`</${tag}>`)
    }
    return true
  }
  if (!copyChildren(template.content, 0) || !hasText) {
    return null
  }

  return {
    sandbox: '',
    srcDoc:
      `${documentHead(
        "connect-src 'none'; frame-src 'none'; script-src 'none'; style-src 'unsafe-inline'"
      )}<style>:root{color-scheme:light dark;font:14px/1.5 system-ui}body{overflow-wrap:anywhere}pre{white-space:pre-wrap}button{font:inherit}</style>` +
      `<body>${parts.join('')}</body>`
  }
}
