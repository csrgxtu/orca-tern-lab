import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { ipcMain, type WebContents } from 'electron'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_KIRO_GRAPHICS_SUBSCRIBE,
  LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE,
  localKiroGraphicsChannel
} from '../../../shared/agent-status/contracts/local-kiro-graphics'
import {
  installKiroGraphicsSubscriptions,
  type KiroGraphicsSubscriptionLookup
} from './tern-lab-kiro-subscriptions'

vi.mock('electron', () => ({ ipcMain: { on: vi.fn() } }))
const { windowOfSender } = vi.hoisted(() => ({ windowOfSender: vi.fn() }))
vi.mock('../../window/app-window-registry', () => ({ windowOfSender }))

const URL = 'http://127.0.0.1:5173/'
const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const OTHER_PANE = 'tab-2:22222222-2222-4222-8222-222222222222'
const entries = new Map<WebContents, { window: EventEmitter; trust: 'full' | 'companion' }>()
const ipc = new EventEmitter()
let lookup: KiroGraphicsSubscriptionLookup

function fixture(trust: 'full' | 'companion' = 'full') {
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: `${URL}?window=1#terminal` },
    isDestroyed: vi.fn(() => false),
    getType: vi.fn(() => 'window')
  })
  const sender = contents as unknown as WebContents
  const window = Object.assign(new EventEmitter(), { webContents: sender })
  entries.set(sender, { window, trust })
  const event = { sender, senderFrame: contents.mainFrame, reply: vi.fn() }
  return {
    window,
    contents,
    event,
    sender,
    subscribe: (...args: unknown[]) => ipc.emit(LOCAL_KIRO_GRAPHICS_SUBSCRIBE, event, ...args),
    unsubscribe: (id: string) => ipc.emit(LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE, event, id)
  }
}

beforeAll(() => {
  vi.stubEnv('ELECTRON_RENDERER_URL', URL)
  vi.mocked(ipcMain.on).mockImplementation((channel, listener) => {
    ipc.on(channel, listener)
    return ipcMain
  })
  windowOfSender.mockImplementation((sender: WebContents) => entries.get(sender))
  lookup = installKiroGraphicsSubscriptions()
})
afterEach(() => {
  for (const { window } of entries.values()) {
    window.emit('closed')
  }
  entries.clear()
})
afterAll(() => vi.unstubAllEnvs())

describe('Kiro pane subscription incarnations', () => {
  it('binds IDs to the registering sender and changes the token only after the last listener leaves', () => {
    expect(installKiroGraphicsSubscriptions()).toBe(lookup)
    const a = fixture()
    const b = fixture()
    const id = randomUUID()
    const second = randomUUID()
    a.subscribe(PANE, id)
    const original = lookup(PANE, a.sender)
    expect(original).toBeDefined()
    expect(a.event.reply).toHaveBeenCalledWith(localKiroGraphicsChannel(PANE), id)
    a.subscribe(OTHER_PANE, id)
    expect(lookup(OTHER_PANE, a.sender)).toBeUndefined()
    expect(lookup(PANE, b.sender)).toBeUndefined()
    b.subscribe(PANE, id)
    expect(lookup(PANE, b.sender)).toBeDefined()
    expect(lookup(PANE, b.sender)).not.toBe(original)
    b.unsubscribe(id)
    a.subscribe(PANE, second)
    a.unsubscribe(id)
    a.unsubscribe(id)
    expect(lookup(PANE, a.sender)).toBe(original)
    a.unsubscribe(second)
    expect(lookup(PANE, a.sender)).toBeUndefined()
    expect(a.window.listenerCount('closed')).toBe(0)
    a.subscribe(PANE, randomUUID())
    expect(lookup(PANE, a.sender)).toBeDefined()
    expect(lookup(PANE, a.sender)).not.toBe(original)
  })

  it('refuses subframes, guests, companion and unregistered windows, and other documents', () => {
    const a = fixture()
    const id = randomUUID()
    ipc.emit(LOCAL_KIRO_GRAPHICS_SUBSCRIBE, { ...a.event, senderFrame: { url: URL } }, PANE, id)
    a.contents.getType.mockReturnValueOnce('webview')
    a.subscribe(PANE, id)
    for (const url of ['file:///tmp/index.html', `${URL}other.html`, 'https://example.org/']) {
      a.contents.mainFrame.url = url
      a.subscribe(PANE, id)
    }
    a.contents.mainFrame.url = URL
    expect(a.event.reply).not.toHaveBeenCalled()
    expect(lookup(PANE, a.sender)).toBeUndefined()
    entries.delete(a.sender)
    a.subscribe(PANE, id)
    expect(a.event.reply).not.toHaveBeenCalled()
    const companion = fixture('companion')
    companion.subscribe(PANE, id)
    expect(lookup(PANE, companion.sender)).toBeUndefined()
  })

  it('refuses malformed or extra input and bounds subscriptions without evicting live listeners', () => {
    const a = fixture()
    const id = randomUUID()
    a.subscribe('/tmp/image.png', id)
    a.subscribe({ path: '/tmp/image.png' }, id)
    a.subscribe(PANE, new Uint8Array(4))
    a.subscribe(PANE, id, { targetId: 1 })
    expect(a.event.reply).not.toHaveBeenCalled()
    a.subscribe(PANE, id)
    for (let i = 1; i < 256; i++) {
      a.subscribe(PANE, randomUUID())
    }
    const original = lookup(PANE, a.sender)
    a.subscribe(OTHER_PANE, randomUUID())
    expect(lookup(OTHER_PANE, a.sender)).toBeUndefined()
    expect(a.contents.listenerCount('did-navigate')).toBe(1)
    a.unsubscribe(id)
    a.subscribe(OTHER_PANE, randomUUID())
    expect(lookup(OTHER_PANE, a.sender)).toBeDefined()
    expect(lookup(PANE, a.sender)).toBe(original)
  })

  it.each(['did-navigate', 'render-process-gone', 'destroyed', 'closed'])(
    'clears all subscriptions on %s, even without a renderer teardown',
    (event) => {
      const a = fixture()
      a.subscribe(PANE, randomUUID())
      a.subscribe(OTHER_PANE, randomUUID())
      const original = lookup(PANE, a.sender)
      expect(original).toBeDefined()
      a.contents.emit('did-navigate-in-page')
      expect(lookup(PANE, a.sender)).toBe(original)
      const emitter = event === 'closed' ? a.window : a.contents
      emitter.emit(event)
      expect(lookup(PANE, a.sender)).toBeUndefined()
      expect(lookup(OTHER_PANE, a.sender)).toBeUndefined()
      expect(a.window.listenerCount('closed')).toBe(0)
      if (event === 'did-navigate') {
        a.subscribe(PANE, randomUUID())
        expect(lookup(PANE, a.sender)).toBeDefined()
        expect(lookup(PANE, a.sender)).not.toBe(original)
      }
    }
  )
})
