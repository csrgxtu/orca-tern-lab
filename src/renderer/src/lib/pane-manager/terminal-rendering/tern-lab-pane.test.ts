// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { safeFit } from '../terminal-fit/pane-fit'
import { getTernLabPane, prepareTernLabPane } from './tern-lab-pane'
import { isTernLabEnabled, mountTernLabSurface } from './tern-lab-surface'

vi.mock('../terminal-fit/pane-fit', () => ({ safeFit: vi.fn() }))
vi.mock('./tern-lab-surface', () => ({ isTernLabEnabled: vi.fn(), mountTernLabSurface: vi.fn() }))

function createPane(bufferType: 'normal' | 'alternate' = 'normal') {
  const container = document.body.appendChild(document.createElement('div'))
  const element = container.appendChild(document.createElement('div'))
  const originalWrite = vi.fn((_data: string | Uint8Array, parsed?: () => void) => parsed?.())
  const input = vi.fn()
  // The fixture implements only the public methods that the pane bridge decorates.
  const pane = {
    xtermContainer: container,
    container,
    fitAddon: { proposeDimensions: () => ({ cols: 80, rows: 24 }) },
    terminal: {
      element,
      buffer: { active: { type: bufferType } },
      write: originalWrite,
      input,
      focus: vi.fn(),
      reset: vi.fn(),
      clear: vi.fn()
    }
  } as unknown as ManagedPaneInternal
  return { pane, input, originalWrite }
}

const binding = {
  isCurrent: () => true,
  acceptsReply: (ptyId: string) => ptyId === 'local-1',
  canInteract: () => true,
  isActivePane: () => true,
  activate: vi.fn()
}

afterEach(() => {
  document.body.replaceChildren()
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

it('does not decorate an unflagged terminal', () => {
  const { pane, originalWrite } = createPane()
  vi.mocked(isTernLabEnabled).mockReturnValue(false)
  prepareTernLabPane(pane)
  expect(pane.terminal.write).toBe(originalWrite)
  expect(getTernLabPane(pane.terminal)).toBeUndefined()
})

it('mirrors replay and live bytes in order; only the model completes writes', async () => {
  vi.mocked(isTernLabEnabled).mockReturnValue(true)
  const surface = { feed: vi.fn<(bytes: Uint8Array) => void>(), focus: vi.fn(), dispose: vi.fn() }
  vi.mocked(mountTernLabSurface).mockResolvedValue(surface)
  const { pane, input, originalWrite } = createPane()
  prepareTernLabPane(pane)
  const lab = getTernLabPane(pane.terminal)!
  const parsed = vi.fn()
  const replay = new Uint8Array([65])
  pane.terminal.write(replay, parsed)
  replay[0] = 67
  lab.mount(binding)
  const [host, hooks] = vi.mocked(mountTernLabSurface).mock.calls[0]
  pane.terminal.write('é', parsed)
  await Promise.resolve()
  pane.terminal.write('\x1b[6n', parsed)
  expect(parsed).toHaveBeenCalledTimes(3)
  expect(originalWrite).toHaveBeenCalledTimes(3)
  expect(surface.feed.mock.calls.map(([bytes]) => [...bytes])).toEqual([
    [65],
    [195, 169],
    [27, 91, 54, 110]
  ])
  expect(input).not.toHaveBeenCalled()
  hooks.onWrite(new Uint8Array([97]))
  expect(input).not.toHaveBeenCalled()
  host.tabIndex = 0
  host.focus()
  hooks.onWrite(new Uint8Array([97]))
  expect(input.mock.calls).toEqual([['a']])
  hooks.onResize(100, 30)
  hooks.onResize(100, 30)
  expect(safeFit).toHaveBeenCalledTimes(1)
  expect(pane.fitAddon.proposeDimensions()).toEqual({ cols: 100, rows: 30 })
  expect(surface.focus).not.toHaveBeenCalled()
  lab.dispose()
  expect(pane.fitAddon.proposeDimensions()).toEqual({ cols: 80, rows: 24 })
  expect(pane.terminal.write).toBe(originalWrite)
  hooks.onWrite(new Uint8Array([98]))
  expect(input).toHaveBeenCalledTimes(1)
})

it('abandons the mirror on queue overflow without aborting the real write or reviving a late mount', async () => {
  vi.mocked(isTernLabEnabled).mockReturnValue(true)
  const surface = { feed: vi.fn(), focus: vi.fn(), dispose: vi.fn() }
  vi.mocked(mountTernLabSurface).mockResolvedValue(surface)
  const { pane, originalWrite } = createPane()
  prepareTernLabPane(pane)
  getTernLabPane(pane.terminal)!.mount(binding)
  const parsed = vi.fn()
  pane.terminal.write(new Uint8Array(1024 * 1024 + 1), parsed)
  expect(parsed).toHaveBeenCalledOnce()
  expect(pane.terminal.write).toBe(originalWrite)
  await Promise.resolve()
  expect(surface.feed).not.toHaveBeenCalled()
  expect(surface.dispose).toHaveBeenCalledOnce()
  expect(pane.container.querySelector('[data-tern-lab]')).toBeNull()
})

it.each(['normal', 'alternate'] as const)(
  'displays only this PTY’s PNG beside the live %s buffer without consuming input',
  async (mode) => {
    const surface = { feed: vi.fn<(bytes: Uint8Array) => void>(), focus: vi.fn(), dispose: vi.fn() }
    vi.mocked(isTernLabEnabled).mockReturnValue(true)
    const frame = document.createElement('iframe')
    frame.tabIndex = 0
    vi.mocked(mountTernLabSurface).mockImplementation(async (host) => {
      host.append(frame)
      return surface
    })
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:first')
      .mockReturnValueOnce('blob:second')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const { pane, input, originalWrite } = createPane(mode)
    prepareTernLabPane(pane)
    const lab = getTernLabPane(pane.terminal)!
    let receive!: (reply: LocalKiroGraphics) => void
    const off = vi.fn()
    lab.mount({
      ...binding,
      listenForKiroGraphics: (callback) => {
        receive = callback
        return off
      }
    })
    await Promise.resolve()
    frame.focus()
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
      ),
      (c) => c.charCodeAt(0)
    )
    const reply: LocalKiroGraphics = {
      ptyId: 'local-1',
      sessionId: 'kiro-session',
      turnId: 'first',
      markdown: '![Chart](chart.png)\n\n$x^2$',
      images: [{ alt: 'Chart', png: Uint8Array.of(99, ...png, 88).subarray(1, -1) }]
    }
    const selector = '[data-tern-lab="ready"] > [data-tern-kiro-images] img'
    receive({ ...reply, ptyId: 'other-pty' })
    expect(create).not.toHaveBeenCalled()
    receive(reply)
    receive(reply)
    const image = pane.container.querySelector<HTMLImageElement>(selector)!
    expect(image.alt).toBe('Chart')
    expect(image.src).toBe('blob:first')
    expect(create).toHaveBeenCalledOnce()
    const blob = create.mock.calls[0][0] as Blob
    expect(blob.type).toBe('image/png')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png)
    expect(surface.feed).toHaveBeenCalledTimes(mode === 'normal' ? 1 : 0)
    if (mode === 'normal') {
      expect(new TextDecoder().decode(surface.feed.mock.calls[0][0])).toContain('"k":"math"')
    }
    expect(document.activeElement).toBe(frame)
    expect(input).not.toHaveBeenCalled()
    expect(originalWrite).not.toHaveBeenCalled()
    vi.mocked(mountTernLabSurface).mock.calls[0][1].onWrite(Uint8Array.of(97))
    expect(input.mock.calls).toEqual([['a']])

    pane.container.querySelector<HTMLButtonElement>('[data-tern-kiro-images] button')!.click()
    expect(revoke).toHaveBeenCalledWith('blob:first')
    receive(reply)
    expect(pane.container.querySelector(selector)).toBeNull()
    receive({ ...reply, turnId: 'second' })
    receive(reply)
    expect(pane.container.querySelector<HTMLImageElement>(selector)?.src).toBe('blob:second')
    lab.dispose()
    expect(off).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:second')
    receive({ ...reply, turnId: 'late' })
    expect(create).toHaveBeenCalledTimes(2)
    expect(pane.container.querySelector(selector)).toBeNull()
  }
)

it('rechecks the buffered reply’s PTY after asynchronous surface mount', async () => {
  const surface = { feed: vi.fn(), focus: vi.fn(), dispose: vi.fn() }
  vi.mocked(isTernLabEnabled).mockReturnValue(true)
  vi.mocked(mountTernLabSurface).mockResolvedValue(surface)
  const { pane } = createPane()
  prepareTernLabPane(pane)
  const lab = getTernLabPane(pane.terminal)!
  let currentPty = 'old'
  let receive!: (reply: LocalKiroGraphics) => void
  lab.mount({
    ...binding,
    acceptsReply: (ptyId) => ptyId === currentPty,
    listenForKiroGraphics: (callback) => {
      receive = callback
      return undefined
    }
  })
  const reply = { ptyId: 'old', sessionId: 'session', turnId: '1', markdown: '$x$', images: [] }
  receive(reply)
  currentPty = 'new'
  await Promise.resolve()
  expect(surface.feed).not.toHaveBeenCalled()
  receive({ ...reply, ptyId: 'new' })
  expect(surface.feed).toHaveBeenCalledOnce()
  lab.dispose()
})
