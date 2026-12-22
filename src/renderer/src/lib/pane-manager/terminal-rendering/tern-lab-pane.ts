import type { Terminal } from '@xterm/xterm'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { focusPanePreservingOverlays } from '../pane-focus/pane-overlay-focus'
import { safeFit } from '../terminal-fit/pane-fit'
import { isTernLabEnabled, mountTernLabSurface } from './tern-lab-surface'
import type { TernLabSurface } from './tern-lab-surface'
import { bindCodexReplies, markdownFeeder } from './tern-lab-markdown-delivery'
import type { LocalCodexReply } from '../../../../../shared/agent-status/contracts/local-codex-reply'
import { isTerminalScrollIntentRebuildInFlight } from '../terminal-scroll/terminal-scroll-intent-rebuild'

type Grid = { cols: number; rows: number }
type PaneBinding = {
  isCurrent: () => boolean
  canInteract: () => boolean
  isActivePane: () => boolean
  activate: () => void
  /** Channels are pane-addressed; also require the current, visible transport's actual PTY. */
  acceptsReply: (ptyId: string) => boolean
  listenForReplies?: (receive: (reply: LocalCodexReply) => void) => (() => void) | undefined
}

type TernLabPane = {
  mount(binding: PaneBinding): void
  offerKiroMarkdown(ptyId: string, markdown: string): void
  dispose(): void
}

const prepared = new WeakMap<Terminal, TernLabPane>()
const MAX_PENDING_BYTES = 1024 * 1024
const MAX_PENDING_CHUNKS = 2048

export function getTernLabPane(terminal: Terminal): TernLabPane | undefined {
  return prepared.get(terminal)
}

export function isDesktopTernLabEnabled(): boolean {
  if (!import.meta.env.DEV || isWebClientLocation()) {
    return false
  }
  if (import.meta.env.VITE_ORCA_TERN_LAB === '1') {
    // The dedicated lab launcher seeds only a fresh profile. Explicit opt-out always wins.
    try {
      if (window.localStorage.getItem('orca.ternLab') === null) {
        window.localStorage.setItem('orca.ternLab', '1')
      }
    } catch {
      return false
    }
  }
  return isTernLabEnabled()
}

/** Capture actual xterm writes (including replay), before the pane publishes its PTY binding. */
export function prepareTernLabPane(pane: ManagedPaneInternal): void {
  const { terminal, xtermContainer, fitAddon } = pane
  if (!terminal.element || prepared.has(terminal) || !isDesktopTernLabEnabled()) {
    return
  }
  const element = terminal.element
  const doc = xtermContainer.ownerDocument
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const pending: Uint8Array[] = []
  const abort = new AbortController()
  let pendingBytes = 0
  let grid: Grid | undefined
  let host: HTMLDivElement | null = null
  let rollback: HTMLButtonElement | null = null
  let surface: TernLabSurface | null = null
  let active = false
  let pendingMarkdown: { ptyId: string; markdown: string } | undefined
  let renderMarkdown: ((ptyId: string, markdown: string) => void) | undefined
  const originalWrite = terminal.write
  const originalFocus = terminal.focus
  const originalPropose = fitAddon.proposeDimensions
  const originalClear = terminal.clear
  const originalReset = terminal.reset
  let previousInert = false

  function stop(restore: boolean): void {
    if (abort.signal.aborted) {
      return
    }
    const hadFocus =
      host?.contains(doc.activeElement) || (rollback && doc.activeElement === rollback)
    const wasActive = active
    active = false
    prepared.delete(terminal)
    abort.abort()
    pending.length = 0
    pendingMarkdown = undefined
    renderMarkdown = undefined
    if (terminal.write === write) {
      terminal.write = originalWrite
    }
    if (terminal.focus === focus) {
      terminal.focus = originalFocus
    }
    if (terminal.clear === clear) {
      terminal.clear = originalClear
    }
    if (terminal.reset === reset) {
      terminal.reset = originalReset
    }
    if (fitAddon.proposeDimensions === propose) {
      fitAddon.proposeDimensions = originalPropose
    }
    if (wasActive) {
      element.inert = previousInert
    }
    try {
      surface?.dispose()
    } catch {
      // The PTY and xterm teardown must not depend on the failed renderer.
    } finally {
      host?.remove()
      rollback?.remove()
      host = null
      rollback = null
      surface = null
      if (restore && wasActive && element.isConnected) {
        try {
          safeFit(pane)
          if (hadFocus) {
            focusPanePreservingOverlays(pane)
          }
        } catch {
          // A simultaneous detach can make layout or focus unavailable; normal reveal retries fit.
        }
      }
    }
  }

  function fail(reason: string): void {
    if (!abort.signal.aborted) {
      console.warn('[tern-lab] Keeping xterm:', reason)
      stop(true)
    }
  }

  function write(data: string | Uint8Array, callback?: () => void): void {
    // The mirror never consumes xterm's callback, credits a delivery, or answers the PTY.
    try {
      if (!data.length || abort.signal.aborted) {
        return
      }
      const space = MAX_PENDING_BYTES - pendingBytes
      if (!surface && (data.length > space || pending.length >= MAX_PENDING_CHUNKS)) {
        fail('Mount output queue full')
        return
      }
      const bytes = typeof data === 'string' ? encoder.encode(data) : data
      if (surface) {
        surface.feed(bytes)
      } else if (bytes.length > space) {
        fail('Mount output queue full')
      } else {
        pendingBytes += bytes.length
        pending.push(typeof data === 'string' ? bytes : new Uint8Array(bytes))
      }
    } catch {
      fail('Could not mirror output')
    } finally {
      originalWrite.call(terminal, data, callback)
    }
  }

  function focus(): void {
    if (!host?.contains(doc.activeElement)) {
      try {
        surface?.focus()
      } catch {
        fail('Could not focus the terminal')
        originalFocus.call(terminal)
      }
    }
  }

  // xterm's imperative clear keeps the cursor line; ANSI clear is not equivalent.
  function clear(): void {
    stop(true)
    originalClear.call(terminal)
  }

  function reset(): void {
    stop(true)
    originalReset.call(terminal)
  }

  function propose(): Grid | undefined {
    return grid ?? originalPropose.call(fitAddon)
  }

  async function mount(binding: PaneBinding): Promise<void> {
    if (abort.signal.aborted) {
      return
    }
    // Do not carry a canvas across a second binding to the same model.
    if (host) {
      return stop(true)
    }
    try {
      host = doc.createElement('div')
      host.dataset.ternLab = 'loading'
      host.style.cssText =
        'position:absolute;inset:0;z-index:1;visibility:hidden;background:#101010'
      host.inert = true
      xtermContainer.append(host)
      if (abort.signal.aborted || !binding.isCurrent()) {
        return stop(false)
      }
      const feedMarkdown = markdownFeeder((bytes) => surface?.feed(bytes))

      const mounted = await mountTernLabSurface(host, {
        signal: abort.signal,
        onWrite(bytes) {
          if (
            active &&
            host?.contains(doc.activeElement) &&
            binding.canInteract() &&
            binding.isActivePane()
          ) {
            terminal.input(decoder.decode(bytes))
          }
        },
        onPointerDown() {
          if (active && host?.contains(doc.activeElement) && binding.canInteract()) {
            binding.activate()
          }
        },
        onResize(cols, rows) {
          if (abort.signal.aborted || !binding.isCurrent()) {
            return
          }
          if (grid?.cols === cols && grid.rows === rows) {
            return
          }
          grid = { cols, rows }
          // Use the same proposal for every Orca fit. safeFit honours replay and mobile ownership;
          // the model's one onResize subscription owns visibility, resize holds, and PTY forwarding.
          if (active) {
            safeFit(pane)
          }
        },
        onFailure: fail
      })
      if (abort.signal.aborted || !binding.isCurrent()) {
        mounted.dispose()
        return stop(false)
      }
      surface = mounted
      for (const bytes of pending) {
        mounted.feed(bytes)
      }
      pending.length = 0
      pendingBytes = 0
      if (abort.signal.aborted) {
        return
      }
      const hadFocus = element.contains(doc.activeElement)
      previousInert = element.inert
      active = true
      terminal.focus = focus
      fitAddon.proposeDimensions = propose
      element.inert = true
      host.inert = false
      host.style.visibility = 'visible'
      host.dataset.ternLab = 'ready'
      const acceptsMarkdown = (id: string): boolean =>
        active &&
        binding.acceptsReply(id) &&
        terminal.buffer.active.type === 'normal' &&
        !isTerminalScrollIntentRebuildInFlight(terminal)
      renderMarkdown = (id, text) => {
        if (acceptsMarkdown(id)) {
          try {
            feedMarkdown(text)
          } catch {
            fail('Could not render reply graphics')
          }
        }
      }
      if (pendingMarkdown) {
        renderMarkdown(pendingMarkdown.ptyId, pendingMarkdown.markdown)
        pendingMarkdown = undefined
      }
      if (abort.signal.aborted) {
        return
      }
      bindCodexReplies(binding.listenForReplies, acceptsMarkdown, feedMarkdown, fail, abort.signal)
      rollback = doc.createElement('button')
      rollback.type = 'button'
      rollback.dataset.ternUseXterm = ''
      rollback.textContent = 'Use xterm'
      rollback.title = 'Keep this session and switch its renderer to xterm'
      rollback.style.cssText =
        'position:absolute;right:0;top:0;z-index:2;font:11px sans-serif;background:#222;color:white;padding:2px 5px'
      rollback.onclick = () => stop(true)
      xtermContainer.append(rollback)
      if (grid) {
        safeFit(pane)
      }
      if (hadFocus && binding.canInteract() && binding.isActivePane()) {
        focusPanePreservingOverlays(pane)
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Surface unavailable')
    }
  }

  terminal.write = write
  terminal.clear = clear
  terminal.reset = reset
  prepared.set(terminal, {
    mount: (binding) => void mount(binding),
    offerKiroMarkdown(ptyId, markdown) {
      if (renderMarkdown) {
        renderMarkdown(ptyId, markdown)
      } else if (!abort.signal.aborted) {
        // Only the latest text waits for WASM; PNGs never wait for a renderer.
        pendingMarkdown = { ptyId, markdown }
      }
    },
    dispose: () => stop(false)
  })
}
