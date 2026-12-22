// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { KiroNotebookHtmlPreview, KiroNotebookWebPreview } from './kiro-notebook-preview'
import { buildNotebookHtmlDocument } from './kiro-notebook-preview-document'

const target = 'https://preview.example/path?first=1&second=2'
const env = 'VITE_ORCA_TERN_WEB_ORIGINS'
const prototype = HTMLIFrameElement.prototype
const original = Object.getOwnPropertyDescriptor(prototype, 'credentialless')

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  if (original) {
    Object.defineProperty(prototype, 'credentialless', original)
  } else {
    Reflect.deleteProperty(prototype, 'credentialless')
  }
})

it('keeps unsupported and non-allowlisted web previews inert', () => {
  Reflect.deleteProperty(prototype, 'credentialless')
  vi.stubGlobal('location', { origin: 'http://localhost:5173' })
  vi.stubEnv(env, 'https://preview.example')
  const view = render(<KiroNotebookWebPreview url={target} />)
  expect(view.getByText(target)).toBeTruthy()
  expect(view.container.querySelector('iframe, a, button')).toBeNull()
  Object.defineProperty(prototype, 'credentialless', { configurable: true, value: false })
  view.rerender(<KiroNotebookWebPreview url="https://unlisted.example/" />)
  expect(view.container.querySelector('iframe, a, button')).toBeNull()
  vi.stubEnv(env, 'https://preview.example,*')
  view.rerender(<KiroNotebookWebPreview url={target} />)
  expect(view.container.querySelector('iframe, a, button')).toBeNull()
})

it('pins the nested navigation policy to the selected origin before emitting its URL', () => {
  Object.defineProperty(prototype, 'credentialless', {
    configurable: true,
    get(this: HTMLIFrameElement) {
      return this.hasAttribute('credentialless')
    }
  })
  vi.stubGlobal('location', { origin: 'http://localhost:5173' })
  vi.stubEnv(env, 'https://preview.example,https://other.example')
  const view = render(<KiroNotebookWebPreview url={target} />)
  expect(view.container.querySelector('iframe, a')).toBeNull()
  fireEvent.click(view.getByRole('button'))
  const frame = view.container.querySelector('iframe')!
  expect(frame.hasAttribute('src')).toBe(false)
  expect(frame.hasAttribute('credentialless')).toBe(true)
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  expect(frame.referrerPolicy).toBe('no-referrer')
  const template = document.createElement('template')
  template.innerHTML = frame.srcdoc
  const policy = template.content.querySelector('meta[http-equiv]')!.getAttribute('content')!
  expect(policy.split('; ')).toContain('frame-src https://preview.example')
  expect(frame.srcdoc.indexOf('frame-src')).toBeLessThan(frame.srcdoc.indexOf('<iframe'))
  const guest = template.content.querySelector('iframe')!
  expect(guest.getAttribute('src')).toBe(target)
  expect(guest.hasAttribute('credentialless')).toBe(true)
  expect(guest.getAttribute('sandbox')).toBe('allow-scripts')
  expect(guest.referrerPolicy).toBe('no-referrer')
  view.rerender(<KiroNotebookWebPreview url="https://other.example/" />)
  expect(view.container.querySelector('iframe')).toBeNull()
})

it('rebuilds local structure without author scripts, network resources or navigation', () => {
  const snapshot = buildNotebookHtmlDocument(`
    <meta http-equiv="refresh" content="0;url=/away"><base href="/away">
    <script>location.replace('/away')</script><style>@import '/fetch';</style>
    <section class="source" style="background:url(/fetch)" onclick="alert(1)">
      <details open><summary>More</summary><a href="/away">Read</a></details>
      <code>&lt;img src=/fetch&gt;</code><img src="/fetch"><iframe src="/away"></iframe>
      <svg><a href="/away">svg</a></svg><button onclick="location.reload()">Run</button>
    </section>`)
  expect(snapshot?.sandbox).toBe('')
  const template = document.createElement('template')
  template.innerHTML = snapshot!.srcDoc
  const contents = template.content
  expect(contents.querySelector('details[open] summary')?.textContent).toBe('More')
  expect(contents.querySelector('details')?.textContent).toContain('Read')
  expect(contents.querySelector('code')?.textContent).toBe('<img src=/fetch>')
  expect(contents.querySelector('button')?.disabled).toBe(true)
  expect(
    contents.querySelector(
      'a, img, svg, [href], [src], [style], [onclick], base, script, iframe, meta[http-equiv="refresh"]'
    )
  ).toBeNull()
  const policy = contents.querySelector('meta[http-equiv]')?.getAttribute('content')
  expect(policy).toContain("default-src 'none'")
  expect(policy).toContain("form-action 'none'")
  expect(policy).toContain("frame-src 'none'")
  expect(policy).toContain("script-src 'none'")
})

it('keeps authored controls disabled without recognizing handlers or reconstructing actions', () => {
  const snapshot = buildNotebookHtmlDocument(`<table><tr><td>Report</td></tr></table>
    <button data-kiro-counter>0</button><button onclick="this.textContent='Clicked'">Press</button>`)
  expect(snapshot?.sandbox).toBe('')
  const template = document.createElement('template')
  template.innerHTML = snapshot!.srcDoc
  expect(template.content.querySelector('table td')?.textContent).toBe('Report')
  expect(
    Array.from(template.content.querySelectorAll('button:disabled'), (b) => b.textContent)
  ).toEqual(['0', 'Press'])
  expect(template.content.querySelector('script, [onclick], [data-kiro-counter]')).toBeNull()
  expect(snapshot!.srcDoc).toContain("script-src 'none'")
})

it('requires fresh activation after close or snapshot replacement and refuses empty/oversized content', () => {
  const view = render(<KiroNotebookHtmlPreview html="<p>Hello</p>" name="reply.html" />)
  expect(view.getByText('Static HTML snapshot: reply.html')).toBeTruthy()
  expect(view.container.querySelector('iframe')).toBeNull()
  fireEvent.click(view.getByRole('button'))
  expect(view.container.querySelector('iframe')?.srcdoc).toContain('<p>Hello</p>')
  expect(view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe('')
  fireEvent.click(view.getByRole('button'))
  expect(view.container.querySelector('iframe')).toBeNull()
  fireEvent.click(view.getByRole('button'))
  view.rerender(<KiroNotebookHtmlPreview html="<script>0</script>" name="reply.html" />)
  expect(view.container.querySelector('iframe')).toBeNull()
  fireEvent.click(view.getByRole('button'))
  expect(view.container.querySelector('button, iframe')).toBeNull()
  expect(view.getByText('No safe HTML snapshot available.')).toBeTruthy()
  expect(buildNotebookHtmlDocument('界'.repeat(90_000))).toBeNull()
})
