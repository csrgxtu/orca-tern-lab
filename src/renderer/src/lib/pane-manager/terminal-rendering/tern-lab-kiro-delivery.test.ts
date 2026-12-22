// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { mountKiroNotebookContent } from './kiro-notebook-content'
import { createKiroDelivery } from './tern-lab-kiro-delivery'

vi.mock('./kiro-notebook-content', () => ({ mountKiroNotebookContent: vi.fn() }))

function setup() {
  const host = document.body.appendChild(document.createElement('div'))
  const live = host.appendChild(document.createElement('div'))
  live.className = 'xterm-container'
  const textarea = live.appendChild(document.createElement('textarea'))
  const released: number[] = []
  vi.mocked(mountKiroNotebookContent).mockImplementation((node, reply) => {
    node.textContent = reply.markdown
    return () => {
      released.push(reply.startedAt)
    }
  })
  const delivery = createKiroDelivery({
    host,
    accepts: (id) => id === 'p',
    focus: () => textarea.focus()
  })
  function receive(startedAt: number, extra: Partial<LocalKiroGraphics> = {}) {
    delivery.receive({
      startedAt,
      ptyId: 'p',
      sessionId: 's',
      turnId: 'turn',
      prompt: `Prompt ${startedAt}`,
      markdown: `Answer ${startedAt}`,
      images: [],
      ...extra
    })
  }
  return { host, live, textarea, receive, delivery, released }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('evicts the oldest turn, including its renderer, without resurrecting delayed duplicates', () => {
  const { host, receive, delivery, released } = setup()
  for (let i = 1; i <= 65; i++) {
    receive(i)
  }
  expect(released).toEqual([1])
  expect(host.querySelectorAll('[data-kiro-turn]')).toHaveLength(64)
  expect(host.querySelector<HTMLElement>('[data-kiro-eviction]')?.hidden).toBe(false)
  receive(1)
  receive(65)
  expect(mountKiroNotebookContent).toHaveBeenCalledTimes(65)
  delivery.dispose()
  delivery.dispose()
  expect(released).toHaveLength(65)
  receive(66)
  expect(host.querySelector('[data-kiro-turn]')).toBeNull()
  expect(host.hasAttribute('data-kiro-notebook')).toBe(false)
})

it('enforces the payload budget independently of the turn count and the current display mode', () => {
  const { host, receive, delivery, released } = setup()
  const images = [{ alt: 'Chart', png: new Uint8Array(4 * 1024 * 1024) }]
  receive(1, { images })
  host.querySelector<HTMLButtonElement>('[data-kiro-mode-toggle]')!.click()
  for (let i = 2; i <= 7; i++) {
    receive(i, { images })
  }
  expect(released).toEqual([1, 2])
  expect(host.querySelectorAll('[data-kiro-turn]')).toHaveLength(5)
  expect(host.dataset.kiroNotebook).toBe('terminal')
  delivery.dispose()
  expect(released).toHaveLength(7)
})

it('counts both HTML and workbook data against the same retained PNG and text budget', () => {
  const { receive, delivery, released } = setup()
  const png = new Uint8Array(4 * 1024 * 1024)
  for (let i = 1; i <= 5; i++) {
    receive(i, { images: [{ alt: '', png }] })
  }
  // With just one file type counted the turn still fits: leave 96 KiB, then add two 64 KiB texts.
  receive(6, {
    images: [{ alt: '', png: png.subarray(96 * 1024) }],
    files: [
      { kind: 'html', name: 'day.html', start: 0, end: 1, html: 'h'.repeat(32 * 1024) },
      {
        kind: 'sheet',
        name: 'day.xlsx',
        start: 2,
        end: 3,
        sheets: [{ name: 'Log', rows: Array.from({ length: 64 }, () => ['v'.repeat(512)]) }]
      }
    ]
  })
  expect(released).toEqual([1])
  delivery.dispose()
})

it('clears the previous Kiro session, rejects stale delivery and tears down detached content', () => {
  const { host, receive, delivery, released } = setup()
  receive(1)
  receive(2, { sessionId: 'next-session' })
  receive(1)
  expect(released).toEqual([1])
  expect(host.querySelectorAll('[data-kiro-turn]')).toHaveLength(1)
  expect(host.querySelector<HTMLElement>('[data-kiro-turn]')?.dataset.sessionId).toBe(
    'next-session'
  )
  host.remove()
  receive(3)
  expect(mountKiroNotebookContent).toHaveBeenCalledTimes(2)
  delivery.setOwner(null)
  delivery.dispose()
  expect(released).toEqual([1, 2])
  expect(host.querySelector('[data-kiro-history]')).toBeNull()
})

it('follows layout growth only at the end; reading, jumping and typing keep their own focus', () => {
  let resized!: () => void
  const disconnect = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe = vi.fn()
      disconnect = disconnect
    }
  )
  const { host, textarea, receive, delivery } = setup()
  let growth = 0
  Object.defineProperties(host, {
    clientHeight: { value: 400 },
    scrollTop: { value: 0, writable: true },
    scrollHeight: {
      get: () => 400 + growth + host.querySelectorAll('[data-kiro-turn]').length * 100
    }
  })
  receive(1)
  expect(host.scrollTop).toBe(100)
  growth = 25 // Image decoding / async content commit before the queued scroll event.
  host.dispatchEvent(new Event('scroll'))
  resized()
  expect(host.scrollTop).toBe(125)
  host.scrollTop = 20
  const history = host.querySelector<HTMLElement>('[data-kiro-history]')!
  history.focus()
  receive(2) // User scroll may not have dispatched yet.
  resized()
  host.dispatchEvent(new Event('scroll'))
  growth += 40
  resized()
  expect(host.scrollTop).toBe(20)
  expect(document.activeElement).toBe(history)
  const jump = host.querySelector<HTMLButtonElement>('[data-kiro-show-live]')!
  jump.click()
  expect(host.scrollTop).toBe(265)
  expect(document.activeElement).toBe(textarea)
  jump.click()
  expect(host.scrollTop).toBe(20)
  expect(document.activeElement).toBe(history)
  textarea.focus()
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  expect(host.scrollTop).toBe(265)
  delivery.dispose()
  expect(disconnect).toHaveBeenCalledOnce()
})
