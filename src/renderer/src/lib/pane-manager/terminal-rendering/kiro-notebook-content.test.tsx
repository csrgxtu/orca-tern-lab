// @vitest-environment happy-dom
// @vitest-environment-options {"url":"http://localhost:3000/"}
import { act, fireEvent } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { mountKiroNotebookContent } from './kiro-notebook-content'

// These tests exercise selection and placement. Each rich component has its own renderer tests.
vi.mock('./kiro-notebook-rich', () => ({
  KiroNotebookMermaid: ({ source }: { source: string }) => <div data-diagram="">{source}</div>,
  KiroNotebookMath: ({ source, display }: { source: string; display: boolean }) => (
    <span data-formula={display ? 'display' : 'inline'}>{source}</span>
  )
}))
vi.mock('./kiro-notebook-preview', () => ({
  KiroNotebookWebPreview: ({ url }: { url: string }) => <span data-request={url} />,
  KiroNotebookHtmlPreview: ({ name }: { name: string }) => <span data-local-html={name} />
}))

const disposals: (() => void)[] = []
const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
)

function show(markdown: string, overrides: Partial<LocalKiroGraphics> = {}) {
  const host = document.body.appendChild(document.createElement('div'))
  let dispose!: () => void
  act(() => {
    dispose = mountKiroNotebookContent(host, {
      ptyId: 'notebook-pty',
      sessionId: 'session',
      turnId: 'first',
      startedAt: 1,
      prompt: 'Fixture',
      images: [],
      markdown,
      ...overrides
    })
  })
  disposals.push(dispose)
  return { host, dispose }
}

function span(source: string, node: string, from = 0) {
  const start = source.indexOf(node, from)
  expect(start).toBeGreaterThanOrEqual(0)
  return { start, end: start + node.length }
}

afterEach(() => {
  act(() => disposals.splice(0).forEach((dispose) => dispose()))
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('places an authenticated image between its authored before/after text, not at a same-alt missing node', () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:source-image')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const ref = '![Chart][measured]'
  const source = `![Chart](absent.png)\r\n\r\n🧪 source-before ${ref} source-after\r\n\r\n[measured]: output.png`
  const { start, end } = span(source, ref)
  const { host, dispose } = show(source, {
    images: [{ png, alt: 'Chart', sourceStart: start, sourceEnd: end }]
  })
  const img = host.querySelector('img')!
  expect(host.querySelectorAll('img')).toHaveLength(1)
  expect(img.previousSibling?.textContent).toBe('🧪 source-before ')
  expect(img.nextSibling?.textContent).toBe(' source-after')
  expect(host.textContent).toContain('Image unavailable: Chart')
  expect([img.dataset.sourceStart, img.dataset.sourceEnd]).toEqual([String(start), String(end)])
  expect([img.src, img.width, img.height]).toEqual(['blob:source-image', 1, 1])
  expect(create).toHaveBeenCalledTimes(1)
  act(dispose)
  expect(host.childNodes).toHaveLength(0)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:source-image')
})

it('reuses verified repeated placements in one reply and never consults a previous reply', () => {
  vi.spyOn(URL, 'createObjectURL')
    .mockReturnValueOnce('blob:first-turn')
    .mockReturnValueOnce('blob:next-turn')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const ref = '![QPS](chart.png)'
  const source = `before ${ref} middle ${ref} after`
  const first = span(source, ref)
  const other = span(source, ref, first.end)
  const a = show(source, {
    images: [{ alt: 'QPS', png, sourceStart: first.start, sourceEnd: first.end, alsoAt: [other] }]
  })
  const b = show(source, {
    turnId: 'next',
    images: [{ alt: 'QPS', png, sourceStart: other.start, sourceEnd: other.end }]
  })
  expect(Array.from(a.host.querySelectorAll('img'), (img) => img.src)).toEqual([
    'blob:first-turn',
    'blob:first-turn'
  ])
  expect(Array.from(b.host.querySelectorAll('img'), (img) => img.src)).toEqual(['blob:next-turn'])
  expect(b.host.querySelector('img')?.dataset.sourceStart).toBe(String(other.start))
  act(a.dispose)
  expect(revoke.mock.calls).toEqual([['blob:first-turn']])
  expect(b.host.querySelector('img')?.isConnected).toBe(true)
  act(b.dispose)
  expect(revoke.mock.calls).toEqual([['blob:first-turn'], ['blob:next-turn']])
})

it('never promotes image syntax inside blockquotes, inline code or quoted examples', () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unquoted')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const ref = '![Chart](chart.png)'
  const source = `> ${ref}\n\n\`${ref}\`\n\n“${ref}” not this one. Here: ${ref}`
  const found = [...source.matchAll(/!\[Chart\]\(chart\.png\)/g)].map(({ index }) => ({
    start: index,
    end: index + ref.length
  }))
  const { host } = show(source, {
    images: [
      {
        alt: 'Chart',
        png,
        sourceStart: found[0].start,
        sourceEnd: found[0].end,
        alsoAt: found.slice(1)
      }
    ]
  })
  const images = host.querySelectorAll('img')
  expect(images).toHaveLength(1)
  expect(images[0].dataset.sourceStart).toBe(String(found[3].start))
  expect(host.querySelector('code')?.textContent).toBe(ref)
})

it('refuses old alt-only maps, partial offsets, conflicting entries, and URL-shaped image targets', () => {
  const create = vi.spyOn(URL, 'createObjectURL')
  const ref = '![QPS](report.png)'
  const remote = '![QPS](https://img.example/chart.png)'
  const source = `${ref} ${ref} ${remote} ${ref}`
  const a = span(source, ref),
    b = span(source, ref, a.end),
    c = span(source, remote)
  const { host } = show(source, {
    images: [
      { alt: 'QPS', png },
      { alt: 'QPS', png, sourceStart: a.start, sourceEnd: a.end - 1 },
      { alt: 'QPS', png, sourceStart: b.start, sourceEnd: b.end },
      { alt: 'other', png, sourceStart: b.start, sourceEnd: b.end },
      { alt: 'QPS', png, sourceStart: c.start, sourceEnd: c.end }
    ]
  })
  expect(create).not.toHaveBeenCalled()
  expect(host.querySelector('[src], a, iframe')).toBeNull()
  expect(host.querySelectorAll('.kiro-notebook-unavailable')).toHaveLength(4)
})

it('inserts local HTML and sheets at exact links and renders cells only as text', () => {
  const html = '[Summary](summary.html)',
    xlsx = '[Stats][book]'
  const source = `First ${html} then ${xlsx} and the end.\n\n[book]: results.xlsx`
  const { host } = show(source, {
    files: [
      {
        ...span(source, xlsx),
        kind: 'sheet',
        name: 'results.xlsx',
        sheets: [
          { name: 'Raw', rows: [['=1+1']] },
          { name: 'Report', rows: [['<b>literal cell</b>']] }
        ]
      },
      { ...span(source, html), kind: 'html', name: 'summary.html', html: '<p>summary</p>' }
    ]
  })
  expect(
    host
      .querySelectorAll('[data-local-html], [data-kiro-notebook-sheet]')[0]
      .hasAttribute('data-local-html')
  ).toBe(true)
  expect(host.querySelector('[data-local-html]')?.nextSibling?.textContent).toBe(' then ')
  expect(host.querySelector('td')?.textContent).toBe('=1+1')
  fireEvent.change(host.querySelector('select')!, { target: { value: '1' } })
  expect(host.querySelector('td')?.textContent).toBe('<b>literal cell</b>')
  expect(host.querySelector('td b, a, iframe')).toBeNull()
  expect(host.querySelector('[data-kiro-notebook-sheet]')?.nextSibling?.textContent).toBe(
    ' and the end.'
  )
})

it('typesets actual formula and complete diagram nodes but not examples or incomplete fences', () => {
  const { host } = show(
    [
      'Use $x$ and then this display:',
      '$$\nx^2\n$$',
      '```mermaid\nflowchart LR\nA --> B\n```',
      '> $quoted$\n>\n> ```mermaid\n> flowchart LR\n> D --> E\n> ```',
      '`$not_math$`',
      '```mermaid\nflowchart LR\nF --> G'
    ].join('\n\n')
  )
  expect(
    Array.from(host.querySelectorAll('[data-formula]'), (el) => el.getAttribute('data-formula'))
  ).toEqual(['inline', 'display'])
  expect(host.querySelectorAll('[data-diagram]')).toHaveLength(1)
  expect(host.querySelector('[data-diagram]')?.textContent).toContain('A --> B')
  expect(host.textContent).toContain('F --> G')
  expect(host.textContent).toContain('$not_math$')
})

it('requests previews only for unquoted explicit named, reference, or standalone approved links', () => {
  vi.stubEnv('VITE_ORCA_TERN_WEB_ORIGINS', 'https://preview.example')
  const url = 'https://preview.example'
  const { host } = show(
    [
      `Before [result](${url}/named) after.`,
      `Then [**table**][t].`,
      `webpage: ${url}/page`,
      `${url}/alone`,
      `Ordinary bare URL: ${url}/prose`,
      `See <${url}/angle>.`,
      `[unapproved](https://other.example/report)`,
      `Example: “read [doc](${url}/quoted)”.`,
      `> [doc](${url}/blockquote)`,
      `\`[doc](${url}/literal)\``,
      '```markdown\n' + `[doc](${url}/fenced)\n` + '```',
      `<img src="${url}/should-not-load.png">`,
      `![unauthorized](${url}/missing.png)`,
      `[t]: ${url}/ref`
    ].join('\n\n')
  )
  expect(
    Array.from(host.querySelectorAll('[data-request]'), (el) => el.getAttribute('data-request'))
  ).toEqual([`${url}/named`, `${url}/ref`, `${url}/page`, `${url}/alone`])
  expect(host.querySelector('a, img, iframe, [src], [srcset]')).toBeNull()
})
