// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { bindPanePtyView } from '@/components/terminal-pane/pty-connection/bind-pane-pty-view'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'
import {
  bindPanePtyFit,
  bindPanePtyFitRelease
} from '@/components/terminal-pane/pty-connection/geometry/pane-pty-fit-binding'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { safeFit } from '../terminal-fit/pane-fit'
import { getTernLabPane, prepareTernLabPane } from './tern-lab-pane'
import { isTernLabEnabled, mountTernLabSurface } from './tern-lab-surface'

vi.mock('../terminal-fit/pane-fit', () => ({ safeFit: vi.fn() }))
vi.mock('./tern-lab-surface', () => ({ isTernLabEnabled: vi.fn(), mountTernLabSurface: vi.fn() }))
vi.mock('@/components/terminal-pane/pty-connection/input/pty-input-forward', () => ({
  installPtyInputForward: vi.fn()
}))
vi.mock('@/components/terminal-pane/pty-connection/geometry/pty-resize-forward', () => ({
  installPtyResizeForward: vi.fn()
}))
vi.mock('@/components/terminal-pane/pty-connection/geometry/pty-resize-geometry', () => ({
  installPtyResizeGeometry: vi.fn()
}))

const selector = ':scope > [data-tern-kiro-images] img'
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

function installBridge() {
  const off = vi.fn()
  const listen = vi.fn<NonNullable<typeof window.api.agentStatus.onLocalKiroGraphics>>()
  listen.mockReturnValue(off)
  const offCodex = vi.fn()
  const codex = vi.fn<NonNullable<typeof window.api.agentStatus.onLocalCodexReply>>()
  codex.mockReturnValue(offCodex)
  vi.stubGlobal('api', { agentStatus: { onLocalKiroGraphics: listen, onLocalCodexReply: codex } })
  return { off, listen, codex, offCodex }
}

function createSession(pane: ManagedPaneInternal, cacheKey = 'pane-a') {
  const getPtyId = vi.fn<() => string | null>().mockReturnValue('local-1')
  const session = {
    cacheKey,
    pane,
    waitTeardowns: [],
    manager: { getActivePane: () => pane },
    claimPendingVisibleRemoteViewport: vi.fn(),
    deps: { tabId: cacheKey, isVisibleRef: { current: true }, isActiveRef: { current: true } },
    executionHostId: 'local',
    transport: { getPtyId }
  } as unknown as ConnectPanePtySession
  bindPanePtyFit(session)
  bindPanePtyFitRelease(session)
  function bindOwner(id: string): void {
    getPtyId.mockReturnValue(id)
    session.setPanePtyFitBinding(id)
    session.activePanePtyBinding = id
  }
  bindOwner('local-1')
  return {
    session,
    bindOwner,
    getPtyId,
    teardown() {
      session.disposed = true
      while (session.waitTeardowns.length) {
        session.waitTeardowns.pop()!()
      }
      session.clearPanePtyFitBinding()
    }
  }
}

function createPane(bufferType: 'normal' | 'alternate' = 'normal') {
  const container = document.body.appendChild(document.createElement('div'))
  container.className = 'pane'
  const xtermContainer = container.appendChild(document.createElement('div'))
  xtermContainer.className = 'xterm-container'
  const element = xtermContainer.appendChild(document.createElement('div'))
  const textarea = element.appendChild(document.createElement('textarea'))
  const originalWrite = vi.fn((_data: string | Uint8Array, parsed?: () => void) => parsed?.())
  const input = vi.fn()
  // The fixture implements only the public methods that the pane bridge decorates.
  const pane = {
    id: 1,
    xtermContainer,
    container,
    fitAddon: { proposeDimensions: () => ({ cols: 80, rows: 24 }) },
    terminal: {
      element,
      buffer: { active: { type: bufferType } },
      write: originalWrite,
      input,
      focus: vi.fn(() => textarea.focus()),
      reset: vi.fn(),
      clear: vi.fn()
    }
  } as unknown as ManagedPaneInternal
  return { pane, input, originalWrite, textarea }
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
  vi.unstubAllGlobals()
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
    const { listen, off, codex } = installBridge()
    const { session, teardown } = createSession(pane)
    bindPanePtyView(session, () => !session.disposed)
    const [[, receive]] = listen.mock.calls
    await Promise.resolve()
    frame.focus()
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
    const [[, receiveCodex]] = codex.mock.calls
    const codexReply = { ...reply, sessionId: 'codex-session' }
    receiveCodex(codexReply)
    receiveCodex(codexReply)
    expect(surface.feed).toHaveBeenCalledTimes(mode === 'normal' ? 2 : 0)
    expect(document.activeElement).toBe(frame)
    expect(input).not.toHaveBeenCalled()
    expect(originalWrite).not.toHaveBeenCalled()
    vi.mocked(mountTernLabSurface).mock.calls[0][1].onWrite(Uint8Array.of(97))
    expect(input.mock.calls).toEqual([['a']])

    pane.container.querySelector<HTMLButtonElement>('[aria-label="Dismiss reply images"]')!.click()
    expect(revoke).toHaveBeenCalledWith('blob:first')
    receive(reply)
    expect(pane.container.querySelector(selector)).toBeNull()
    receive({ ...reply, turnId: 'second' })
    receive(reply)
    expect(pane.container.querySelector<HTMLImageElement>(selector)?.src).toBe('blob:second')
    teardown()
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
  lab.mount({ ...binding, acceptsReply: (ptyId) => ptyId === currentPty })
  lab.offerKiroMarkdown('old', '$x$')
  currentPty = 'new'
  await Promise.resolve()
  expect(surface.feed).not.toHaveBeenCalled()
  lab.offerKiroMarkdown('new', '$x$')
  expect(surface.feed).toHaveBeenCalledOnce()
  lab.dispose()
})

it.each(['output stall', 'Use xterm', 'reset'] as const)(
  'keeps the full-screen Kiro turn admitted on the same PTY across %s',
  async (fallback) => {
    const bridge = installBridge()
    const { pane, input, originalWrite, textarea } = createPane('alternate')
    const { session, teardown } = createSession(pane)
    const frame = document.createElement('iframe')
    frame.tabIndex = 0
    const surface = { feed: vi.fn(), focus: vi.fn(), dispose: vi.fn() }
    vi.mocked(isTernLabEnabled).mockReturnValue(true)
    vi.mocked(mountTernLabSurface).mockImplementation(async (host) => {
      host.append(frame)
      return surface
    })
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    prepareTernLabPane(pane)
    bindPanePtyView(session, () => !session.disposed)
    await Promise.resolve()

    frame.focus()
    const [[, hooks]] = vi.mocked(mountTernLabSurface).mock.calls
    hooks.onWrite(new TextEncoder().encode('plot the chart\r'))
    expect(input).toHaveBeenCalledWith('plot the chart\r')
    const [[paneKey, receiveAdmittedTurn]] = bridge.listen.mock.calls
    expect(paneKey).toBe(session.cacheKey)
    expect(session.transport.getPtyId()).toBe(reply.ptyId)
    pane.terminal.write('Working…')
    // One case already has a previous turn on screen when the renderer fails.
    if (fallback === 'Use xterm') {
      receiveAdmittedTurn({ ...reply, turnId: 'previous' })
      pane.container
        .querySelector<HTMLButtonElement>('[aria-label="Increase image height"]')!
        .click()
      expect(pane.container.querySelector(selector)).not.toBeNull()
    }
    const existingImage = pane.container.querySelector(selector)
    if (fallback === 'output stall') {
      hooks.onFailure('Tern stopped consuming output')
    } else if (fallback === 'Use xterm') {
      pane.container.querySelector<HTMLButtonElement>('[data-tern-use-xterm]')!.click()
    } else {
      pane.terminal.reset()
    }
    expect(pane.container.querySelector('iframe, [data-tern-lab]')).toBeNull()
    expect(pane.container.querySelector(selector)).toBe(existingImage)
    expect(document.activeElement).toBe(textarea)
    expect(bridge.offCodex).toHaveBeenCalledOnce()
    expect(bridge.off).not.toHaveBeenCalled()
    expect(bridge.listen).toHaveBeenCalledOnce()
    expect(session.transport.getPtyId()).toBe(reply.ptyId)
    expect(pane.terminal.write).toBe(originalWrite)
    pane.terminal.write('Done')
    receiveAdmittedTurn(reply)
    expect(pane.container.querySelector<HTMLImageElement>(selector)?.src).toBe('blob:chart')
    expect(document.activeElement).toBe(textarea)
    expect(surface.feed).toHaveBeenCalledOnce()
    expect(originalWrite.mock.calls.map(([text]) => text)).toEqual(['Working…', 'Done'])
    if (fallback === 'Use xterm') {
      expect(pane.container.style.getPropertyValue('--kiro-strip-height')).toBe('40%')
    }
    expect(mountTernLabSurface).toHaveBeenCalledOnce()
    bridge.codex.mock.calls[0][1]({ ...reply, turnId: 'late-codex' })
    expect(surface.feed).toHaveBeenCalledOnce()
    teardown()
    expect(bridge.off).toHaveBeenCalledOnce()
    expect(pane.container.style.getPropertyValue('--kiro-strip-height')).toBe('')
    expect(revoke).toHaveBeenCalledWith('blob:chart')
    receiveAdmittedTurn({ ...reply, turnId: 'late' })
    expect(create).toHaveBeenCalledTimes(fallback === 'Use xterm' ? 2 : 1)
    expect(pane.container.querySelector(selector)).toBeNull()
  }
)

it.each(['never prepared', 'mount failure'] as const)(
  'binds PNGs without a Tern renderer (%s) and clears them on PTY rotation',
  async (state) => {
    const bridge = installBridge()
    vi.mocked(isTernLabEnabled).mockReturnValue(true)
    const { pane } = createPane('alternate')
    const { session, bindOwner, getPtyId, teardown } = createSession(pane)
    if (state === 'mount failure') {
      vi.mocked(mountTernLabSurface).mockRejectedValue(new Error('No WASM'))
      prepareTernLabPane(pane)
    }
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    bindPanePtyView(session, () => !session.disposed)
    await Promise.resolve()
    expect(pane.container.querySelector('[data-tern-lab]')).toBeNull()
    expect(bridge.codex).not.toHaveBeenCalled()
    const [[, receive]] = bridge.listen.mock.calls
    receive(reply)
    expect(pane.container.querySelector<HTMLImageElement>(selector)?.alt).toBe('Chart')
    bindOwner('local-2')
    expect(revoke).toHaveBeenCalledWith('blob:chart')
    expect(pane.container.querySelector(selector)).toBeNull()
    receive(reply)
    getPtyId.mockReturnValue('different-transport')
    receive({ ...reply, ptyId: 'local-2' })
    expect(create).toHaveBeenCalledOnce()
    getPtyId.mockReturnValue('local-2')
    receive({ ...reply, ptyId: 'local-2' })
    expect(create).toHaveBeenCalledTimes(2)
    expect(bridge.listen).toHaveBeenCalledOnce()
    teardown()
    expect(bridge.off).toHaveBeenCalledOnce()
    expect(pane.container.querySelector(selector)).toBeNull()
  }
)

it.each(['not opted in', 'web', 'remote', 'unresolved'] as const)(
  'never opens a graphics subscription for %s',
  (reason) => {
    const { listen } = installBridge()
    const { pane } = createPane()
    const { session, teardown } = createSession(pane)
    vi.mocked(isTernLabEnabled).mockReturnValue(reason !== 'not opted in')
    if (reason === 'web') {
      vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    } else if (reason === 'remote') {
      session.executionHostId = 'ssh'
    } else if (reason === 'unresolved') {
      session.terminalOwnerUnresolved = true
    }
    bindPanePtyView(session, () => !session.disposed)
    expect(listen).not.toHaveBeenCalled()
    teardown()
  }
)

it('keeps simultaneous pane subscriptions and their teardown independent', () => {
  vi.mocked(isTernLabEnabled).mockReturnValue(true)
  const { listen } = installBridge()
  const first = createSession(createPane('alternate').pane)
  const second = createSession(createPane('alternate').pane, 'pane-b')
  second.bindOwner('local-2')
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  bindPanePtyView(first.session, () => !first.session.disposed)
  bindPanePtyView(second.session, () => !second.session.disposed)
  const [[firstKey, receiveFirst], [secondKey, receiveSecond]] = listen.mock.calls
  expect([firstKey, secondKey]).toEqual(['pane-a', 'pane-b'])
  receiveSecond(reply)
  receiveFirst(reply)
  expect(second.session.pane.container.querySelector(selector)).toBeNull()
  expect(first.session.pane.container.querySelector(selector)).not.toBeNull()
  receiveSecond({ ...reply, ptyId: 'local-2' })
  first.teardown()
  expect(first.session.pane.container.querySelector(selector)).toBeNull()
  expect(second.session.pane.container.querySelector(selector)).not.toBeNull()
  second.teardown()
})
