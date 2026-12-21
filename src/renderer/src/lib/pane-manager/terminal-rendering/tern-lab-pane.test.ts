// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { safeFit } from '../terminal-fit/pane-fit'
import { getTernLabPane, prepareTernLabPane } from './tern-lab-pane'
import { isTernLabEnabled, mountTernLabSurface } from './tern-lab-surface'

vi.mock('../terminal-fit/pane-fit', () => ({ safeFit: vi.fn() }))
vi.mock('./tern-lab-surface', () => ({ isTernLabEnabled: vi.fn(), mountTernLabSurface: vi.fn() }))

function createPane() {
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
  canInteract: () => true,
  isActivePane: () => true,
  activate: vi.fn()
}

afterEach(() => {
  document.body.replaceChildren()
  vi.resetAllMocks()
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
