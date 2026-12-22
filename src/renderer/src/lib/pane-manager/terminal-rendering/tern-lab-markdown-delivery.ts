import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { LocalCodexReply } from '../../../../../shared/agent-status/contracts/local-codex-reply'
import { buildTernReplyGraphics } from './tern-lab-reply-graphics'
import { getTernWebOrigins } from './tern-lab-web-policy'

export function markdownFeeder(feed: (bytes: Uint8Array) => void) {
  const origins =
    'credentialless' in HTMLIFrameElement.prototype
      ? getTernWebOrigins(import.meta.env.VITE_ORCA_TERN_WEB_ORIGINS, location.origin)
      : []
  return (markdown: string) => {
    const bytes = buildTernReplyGraphics(markdown, `reply-${createNonSecureContextUuid()}`, origins)
    if (bytes) {
      feed(bytes)
    }
  }
}

export function bindCodexReplies(
  listen: ((receive: (reply: LocalCodexReply) => void) => (() => void) | undefined) | undefined,
  accepts: (id: string) => boolean,
  feed: (s: string) => void,
  fail: (s: string) => void,
  signal: AbortSignal
): void {
  let lastSession: string | undefined, lastTurn: string | undefined
  const off = listen?.(({ ptyId, sessionId, turnId, markdown }) => {
    if (!accepts(ptyId) || (lastSession === sessionId && lastTurn === turnId)) {
      return
    }
    lastSession = sessionId
    lastTurn = turnId
    try {
      feed(markdown)
    } catch {
      fail('Could not render reply graphics')
    }
  })
  if (off) {
    signal.addEventListener('abort', off, { once: true })
  }
}
