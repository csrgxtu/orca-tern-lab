import type Katex from 'katex'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import '@/assets/mermaid-diagrams.css'
import { mermaidRenderer } from '@/components/editor/diagrams/mermaid-renderer'
import {
  mermaidSvgHasAuthoredLabelColors,
  readableMermaidLabels
} from '../../../../../shared/document-preview/mermaid-diagram'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../shared/markdown/markdown-math-rules'

const referenceAttributes = ['href', 'xlink:href'] as const

// The store escapes labels, filters styles, disables images and sanitizes the SVG.
// Its links are valid in document previews, but never interactive in a notebook cell.
function notebookDiagram(markup: string, source: string): SVGSVGElement | null {
  const template = document.createElement('template')
  template.innerHTML = markup
  const svg = template.content.querySelector('svg')
  if (!svg) {
    return null
  }
  // Work in inert template contents. Removing a link only after mounting it would
  // leave a live navigation target (including middle-click and the context menu).
  for (const link of svg.querySelectorAll('a')) {
    link.replaceWith(...link.childNodes)
  }
  const media = svg.querySelectorAll(
    'image, feImage, img, mglyph, picture, audio, video, [src], [srcset]'
  )
  for (const element of media) {
    element.remove()
  }
  // Inspect qualified attribute names so legacy xlink:href is covered as well as href.
  // Local paint servers and symbol references are part of the drawing, not links.
  for (const node of svg.getElementsByTagName('*')) {
    for (const name of referenceAttributes) {
      const href = node.getAttribute(name)
      if (href !== null && !(node.namespaceURI === svg.namespaceURI && href.startsWith('#'))) {
        node.removeAttribute(name)
      }
    }
  }
  svg.setAttribute('role', 'img')
  if (!svg.hasAttribute('aria-label') && !svg.hasAttribute('aria-labelledby')) {
    svg.setAttribute('aria-label', svg.querySelector('title')?.textContent || source)
  }
  return svg
}

export function KiroNotebookMermaid({ source }: { source: string }): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const idPrefix = `kiro-notebook-${useId().replace(/[^\w-]/g, '')}`
  const renderer = useSyncExternalStore(
    mermaidRenderer.subscribe,
    () => mermaidRenderer.read(source),
    () => null
  )
  useEffect(() => {
    if (!renderer) {
      // The source remains visible if the local chunk fails; the store owns the shared load.
      void mermaidRenderer.load(source).catch(() => undefined)
    }
  }, [renderer, source])

  const diagram = useMemo(() => {
    if (!renderer) {
      return null
    }
    try {
      const { svg: markup } = renderer(source, idPrefix)
      const svg = notebookDiagram(markup, source)
      return svg && { svg, hasAuthoredColors: mermaidSvgHasAuthoredLabelColors(markup) }
    } catch {
      return null
    }
  }, [idPrefix, renderer, source])

  useLayoutEffect(() => {
    if (!diagram || !host.current) {
      return
    }
    const { svg, hasAuthoredColors } = diagram
    host.current.replaceChildren(svg)
    if (!hasAuthoredColors) {
      return
    }
    readableMermaidLabels(svg)
    const palette = (): string => {
      const style = getComputedStyle(svg)
      return `${style.getPropertyValue('--pele-surface')}|${style.getPropertyValue('--pele-bg')}`
    }
    let painted = palette()
    const observer = new MutationObserver(() => {
      const next = palette()
      if (next !== painted) {
        painted = next
        readableMermaidLabels(svg)
      }
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-code-editor-theme']
    })
    return () => observer.disconnect()
  }, [diagram])

  return diagram ? (
    <div ref={host} className="kiro-notebook-mermaid mermaid-block" />
  ) : (
    <pre className="kiro-notebook-mermaid">
      <code>{source}</code>
    </pre>
  )
}

export function KiroNotebookMath({
  source,
  display
}: {
  source: string
  display: boolean
}): React.JSX.Element {
  const [katex, setKatex] = useState<typeof Katex | null>(null)
  useEffect(() => {
    let mounted = true
    void Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
      ([module]) => {
        if (mounted) {
          setKatex(module.default)
        }
      },
      () => {
        // Keep the readable TeX if the typesetter or its stylesheet cannot load.
      }
    )
    return () => {
      mounted = false
    }
  }, [])

  const html = useMemo(() => {
    try {
      return katex?.renderToString(source, {
        ...MARKDOWN_MATH_KATEX_SETTINGS,
        displayMode: display,
        throwOnError: true
      })
    } catch {
      return undefined
    }
  }, [display, katex, source])

  // Even display math can originate inside a paragraph; KaTeX styles its own display span.
  return html === undefined ? (
    <code style={{ whiteSpace: 'pre-wrap', display: display ? 'block' : 'inline' }}>{source}</code>
  ) : (
    <span className="kiro-notebook-math" dangerouslySetInnerHTML={{ __html: html }} />
  )
}
