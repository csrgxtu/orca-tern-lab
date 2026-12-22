// @vitest-environment happy-dom

import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mermaidRenderer } from '@/components/editor/diagrams/mermaid-renderer'
import { KiroNotebookMath, KiroNotebookMermaid } from './kiro-notebook-rich'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('KiroNotebookMermaid', () => {
  it('mounts a non-interactive SVG when the shared renderer becomes ready', () => {
    const source = 'flowchart LR\nA --> B'
    const read = vi.spyOn(mermaidRenderer, 'read').mockReturnValue(null)
    const load = vi.spyOn(mermaidRenderer, 'load').mockResolvedValue(undefined)
    const unsubscribe = vi.fn()
    let notify: (() => void) | undefined
    vi.spyOn(mermaidRenderer, 'subscribe').mockImplementation((listener) => {
      notify = listener
      return unsubscribe
    })
    const { container, getByRole, unmount } = render(<KiroNotebookMermaid source={source} />)
    expect(container.querySelector('code')?.textContent).toBe(source)
    expect(load).toHaveBeenCalledWith(source)

    // The shared sanitizer permits links for documents; notebook output is more restrictive.
    read.mockReturnValue(() => ({
      width: 120,
      height: 40,
      svg: `<svg class="pele" xmlns="http://www.w3.org/2000/svg"><title>Sample flow</title>
        <a target="_blank" href="https://example.invalid/"><text>Start</text></a>
        <image href="https://example.invalid/diagram.png" />
        <foreignObject><div><img src="https://example.invalid/label.png" /></div></foreignObject>
        <defs><path id="arrow" d="M0 0h1" /></defs><use href="#arrow" />
        <use href="https://example.invalid/graphic.svg#part" />
        <use xlink:href="https://example.invalid/legacy.svg#part" /></svg>`
    }))
    act(() => notify?.())
    const svg = getByRole('img', { name: 'Sample flow' })
    expect(svg.querySelector('text')?.textContent).toBe('Start')
    expect(svg.querySelector('a, [target], image, img, [src]')).toBeNull()
    expect(Array.from(svg.querySelectorAll('[href]'), (node) => node.getAttribute('href'))).toEqual(
      ['#arrow']
    )
    expect(svg.innerHTML).not.toContain('example.invalid')
    unmount()
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('shows the literal current source after a load or render failure', async () => {
    const source = '<img src="not-a-diagram">'
    const read = vi.spyOn(mermaidRenderer, 'read').mockReturnValue(null)
    vi.spyOn(mermaidRenderer, 'load').mockRejectedValue(new Error('unavailable chunk'))
    const { container, rerender } = render(<KiroNotebookMermaid source={source} />)
    await act(async () => undefined)
    expect(container.querySelector('code')?.textContent).toBe(source)
    expect(container.querySelector('img')).toBeNull()

    read.mockReturnValue(() => {
      throw new Error('invalid diagram')
    })
    rerender(<KiroNotebookMermaid source="different invalid source" />)
    expect(container.querySelector('code')?.textContent).toBe('different invalid source')
  })
})

describe('KiroNotebookMath', () => {
  it('typesets inline and display math with accessible MathML, then falls back on invalid TeX', async () => {
    const source = String.raw`\frac{1}{2}`
    const { container, rerender } = render(<KiroNotebookMath source={source} display={false} />)
    await waitFor(() => expect(container.querySelector('.katex math mfrac')).not.toBeNull())
    expect(container.querySelector('annotation')?.textContent).toBe(source)
    expect(container.querySelector('.katex-display')).toBeNull()
    rerender(<KiroNotebookMath source={source} display />)
    expect(container.querySelector('.katex-display math')).not.toBeNull()

    const invalid = String.raw`\frac{<img src=x>}`
    rerender(<KiroNotebookMath source={invalid} display />)
    expect(container.querySelector('code')?.textContent).toBe(invalid)
    expect(container.querySelector('math, img')).toBeNull()
  })

  it.each([
    String.raw`\href{https://example.invalid}{label}`,
    String.raw`\includegraphics{https://example.invalid/image.png}`
  ])('keeps untrusted TeX commands inert: %s', async (source) => {
    const { container } = render(<KiroNotebookMath source={source} display={false} />)
    await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull())
    expect(container.querySelector('a, img, [href], [src], [target]')).toBeNull()
  })
})
