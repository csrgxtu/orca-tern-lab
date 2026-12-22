import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { createKiroImageStrip, type KiroImageStrip } from './tern-lab-kiro-images'

type Delivery = {
  host: HTMLElement
  signal: AbortSignal
  accepts(ptyId: string): boolean
  listen?: (receive: (reply: LocalKiroGraphics) => void) => (() => void) | undefined
  focus(): void
  markdown(text: string): void
}

/** Subscribe before the WASM mount. Only the latest pending live turn may cross that boundary. */
export function bindKiroDelivery(d: Delivery): () => void {
  let strip: KiroImageStrip | undefined
  let pending: LocalKiroGraphics | undefined
  let active = false
  const seen = new Set<string>()
  function show(reply: LocalKiroGraphics): void {
    if (d.signal.aborted || !d.accepts(reply.ptyId)) {
      return
    }
    if (reply.images.length) {
      strip ??= createKiroImageStrip(d.host, d.focus)
    }
    strip?.show(reply.images)
    d.markdown(reply.markdown)
  }
  const off = d.listen?.((reply) => {
    if (d.signal.aborted || !d.accepts(reply.ptyId)) {
      return
    }
    const key = JSON.stringify([reply.ptyId, reply.sessionId, reply.turnId])
    if (seen.has(key)) {
      return
    }
    if (seen.size === 64) {
      seen.delete(seen.values().next().value!)
    }
    seen.add(key)
    if (active) {
      show(reply)
    } else {
      pending = reply
    }
  })
  d.signal.addEventListener(
    'abort',
    () => {
      off?.()
      pending = undefined
      strip?.dispose()
    },
    { once: true }
  )
  return () => {
    active = true
    if (pending) {
      show(pending)
    }
    pending = undefined
  }
}
