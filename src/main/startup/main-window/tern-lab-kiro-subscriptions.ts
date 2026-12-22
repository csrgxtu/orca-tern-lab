import { pathToFileURL } from 'node:url'
import { ipcMain, type BrowserWindow, type WebContents, type WebFrameMain } from 'electron'
import {
  LOCAL_KIRO_GRAPHICS_SUBSCRIBE,
  LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE,
  localKiroGraphicsChannel
} from '../../../shared/agent-status/contracts/local-kiro-graphics'
import { isLoopbackHttpUrl } from '../../../shared/workspace/ports/localhost-worktree-labels'
import { isStablePaneId, parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { windowOfSender } from '../../window/app-window-registry'
import { desktopRendererHtmlPath } from '../../window/desktop-bundle-paths'

const MAX_WINDOWS = 64
const MAX_LISTENERS_PER_WINDOW = 256

export type KiroGraphicsSubscriptionLookup = (
  paneKey: string,
  target: WebContents
) => object | undefined
type WindowSubscriptions = {
  frame: WebFrameMain
  ids: Map<string, string>
  panes: Map<string, { count: number; token: object }>
  dispose: () => void
}

function localRendererDocument(): string | undefined {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!devUrl) {
    return pathToFileURL(desktopRendererHtmlPath('index.html')).href
  }
  if (!isLoopbackHttpUrl(devUrl)) {
    return undefined
  }
  const url = new URL(devUrl)
  url.search = ''
  url.hash = ''
  return url.href
}

let lookup: KiroGraphicsSubscriptionLookup | undefined

/** Install only inside the desktop lab gate. A token proves continuous interest, not ownership. */
export function installKiroGraphicsSubscriptions(): KiroGraphicsSubscriptionLookup {
  if (lookup) {
    return lookup
  }
  const document = localRendererDocument()
  const windows = new Map<WebContents, WindowSubscriptions>()

  function trustedWindow(
    sender: WebContents,
    frame: WebFrameMain | null
  ): BrowserWindow | undefined {
    if (!document || !frame || sender.isDestroyed() || frame !== sender.mainFrame) {
      return undefined
    }
    const entry = windowOfSender(sender)
    if (
      entry?.trust !== 'full' ||
      entry.window.webContents !== sender ||
      sender.getType() !== 'window'
    ) {
      return undefined
    }
    const url = frame.url
    if (url === document) {
      return entry.window
    }
    const suffix = url[document.length]
    return (suffix === '?' || suffix === '#') && url.startsWith(document) ? entry.window : undefined
  }

  function track(
    sender: WebContents,
    frame: WebFrameMain,
    window: BrowserWindow
  ): WindowSubscriptions {
    const dispose = (): void => {
      windows.delete(sender)
      sender.off('did-navigate', dispose)
      sender.off('render-process-gone', dispose)
      sender.off('destroyed', dispose)
      window.off('closed', dispose)
    }
    // did-navigate is a committed main-frame document replacement (including reload),
    // not a hash change, subframe load, or cancelled external navigation.
    sender.once('did-navigate', dispose)
    sender.once('render-process-gone', dispose)
    sender.once('destroyed', dispose)
    window.once('closed', dispose)
    const state: WindowSubscriptions = { frame, ids: new Map(), panes: new Map(), dispose }
    windows.set(sender, state)
    return state
  }

  ipcMain.on(LOCAL_KIRO_GRAPHICS_SUBSCRIBE, (event, ...args: unknown[]) => {
    const [paneKey, id] = args
    if (
      args.length !== 2 ||
      typeof paneKey !== 'string' ||
      paneKey.length > 200 ||
      !parsePaneKey(paneKey) ||
      typeof id !== 'string' ||
      id.length !== 36 ||
      !isStablePaneId(id)
    ) {
      return
    }
    const { sender, senderFrame } = event
    const window = trustedWindow(sender, senderFrame)
    if (!window || !senderFrame) {
      return
    }
    let state = windows.get(sender)
    if (state && state.frame !== senderFrame) {
      state.dispose()
      state = undefined
    }
    if (!state && windows.size >= MAX_WINDOWS) {
      return
    }
    state ??= track(sender, senderFrame, window)
    if (state.ids.size >= MAX_LISTENERS_PER_WINDOW || state.ids.has(id)) {
      return
    }
    try {
      // Same recipient and ordered channel as the graphics. Only echo the validated ID.
      event.reply(localKiroGraphicsChannel(paneKey), id)
    } catch {
      if (!state.ids.size) {
        state.dispose()
      }
      return
    }
    const pane = state.panes.get(paneKey)
    if (pane) {
      pane.count++
    } else {
      state.panes.set(paneKey, { count: 1, token: {} })
    }
    state.ids.set(id, paneKey)
  })

  ipcMain.on(LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE, (event, ...args: unknown[]) => {
    const [id] = args
    const state = windows.get(event.sender)
    if (
      args.length !== 1 ||
      typeof id !== 'string' ||
      id.length !== 36 ||
      !state ||
      state.frame !== event.senderFrame ||
      !trustedWindow(event.sender, event.senderFrame)
    ) {
      return
    }
    const paneKey = state.ids.get(id)
    if (paneKey === undefined) {
      return
    }
    state.ids.delete(id)
    const pane = state.panes.get(paneKey)!
    if (--pane.count === 0) {
      state.panes.delete(paneKey)
    }
    if (state.ids.size === 0) {
      state.dispose()
    }
  })

  lookup = (paneKey, target) => {
    const state = windows.get(target)
    return state && trustedWindow(target, state.frame) ? state.panes.get(paneKey)?.token : undefined
  }
  return lookup
}
