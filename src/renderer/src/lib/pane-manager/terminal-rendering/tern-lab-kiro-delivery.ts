import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { createKiroImageStrip, type KiroImageStrip } from './tern-lab-kiro-images'

type Delivery = {
  host: HTMLElement
  accepts(ptyId: string): boolean
  focus(): void
  markdown?(ptyId: string, text: string): void
}

export function createKiroDelivery(d: Delivery) {
  let strip: KiroImageStrip | undefined
  let owner: string | null = null
  let disposed = false
  const seen = new Set<string>()

  function setOwner(ptyId: string | null): void {
    if (ptyId !== owner) {
      strip?.dispose()
      strip = undefined
      seen.clear()
      owner = ptyId
    }
  }

  return {
    setOwner,
    receive(reply: LocalKiroGraphics): void {
      if (disposed || !d.accepts(reply.ptyId)) {
        return
      }
      setOwner(reply.ptyId)
      const key = JSON.stringify([reply.sessionId, reply.turnId])
      if (seen.has(key)) {
        return
      }
      if (seen.size === 64) {
        seen.delete(seen.values().next().value!)
      }
      seen.add(key)
      if (reply.images.length) {
        strip ??= createKiroImageStrip(d.host, d.focus)
      }
      strip?.show(reply.images)
      d.markdown?.(reply.ptyId, reply.markdown)
    },
    dispose(): void {
      disposed = true
      setOwner(null)
    }
  }
}
