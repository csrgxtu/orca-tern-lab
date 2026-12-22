import { EventEmitter } from 'node:events'
import { ipcRenderer } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_KIRO_GRAPHICS_SUBSCRIBE,
  LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE,
  localKiroGraphicsChannel,
  type LocalKiroGraphics
} from '../../../shared/agent-status/contracts/local-kiro-graphics'
import { agentStatusApi } from './agent-status-bridge'

vi.mock('electron', () => ({
  get ipcRenderer() {
    return renderer
  }
}))

const renderer = Object.assign(new EventEmitter(), { send: vi.fn() })

const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
const channel = localKiroGraphicsChannel(paneKey)
const graphics: LocalKiroGraphics = {
  ptyId: 'pty',
  sessionId: 'session',
  turnId: 'turn',
  prompt: 'Draw',
  startedAt: 1,
  markdown: 'chart',
  images: [{ alt: 'chart', png: Uint8Array.of(1) }]
}

afterEach(() => {
  ipcRenderer.removeAllListeners()
  vi.mocked(ipcRenderer.send).mockReset()
})

describe('onLocalKiroGraphics', () => {
  it('attaches before registration, ignores stale traffic and exposes only the payload', () => {
    const receive = vi.fn()
    const send = vi.mocked(ipcRenderer.send)
    send.mockImplementationOnce((_control, _key, id) => {
      ipcRenderer.emit(channel, {}, 'an-earlier-registration')
      ipcRenderer.emit(channel, {}, graphics)
      expect(receive).not.toHaveBeenCalled()
      ipcRenderer.emit(channel, {}, id)
      ipcRenderer.emit(channel, {}, graphics)
    })
    const close = agentStatusApi.onLocalKiroGraphics(paneKey, receive)
    expect(send).toHaveBeenCalledWith(LOCAL_KIRO_GRAPHICS_SUBSCRIBE, paneKey, expect.any(String))
    expect(receive.mock.calls).toEqual([[graphics]])
    const id = send.mock.calls[0][2]
    close()
    close()
    expect(send.mock.calls.slice(1)).toEqual([[LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE, id]])
    expect(ipcRenderer.listenerCount(channel)).toBe(0)
  })

  it('can close before admission without a late acknowledgement reviving the listener', () => {
    const receive = vi.fn()
    const close = agentStatusApi.onLocalKiroGraphics(paneKey, receive)
    const [[, , id]] = vi.mocked(ipcRenderer.send).mock.calls
    close()
    ipcRenderer.emit(channel, {}, id)
    ipcRenderer.emit(channel, {}, graphics)
    expect(receive).not.toHaveBeenCalled()
  })

  it('leaves no listener behind if the registration send fails', () => {
    vi.mocked(ipcRenderer.send).mockImplementationOnce(() => {
      throw new Error('closed')
    })
    expect(() => agentStatusApi.onLocalKiroGraphics(paneKey, vi.fn())).toThrow('closed')
    expect(ipcRenderer.listenerCount(channel)).toBe(0)
  })
})
