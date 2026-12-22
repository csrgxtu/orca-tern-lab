import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { createNotebookView, type NotebookView } from './kiro-notebook-view'

type Delivery = {
  host: HTMLElement
  accepts(ptyId: string): boolean
  focus(): void
}

const MAX_TURNS = 64
const MAX_BYTES = 24 * 1024 * 1024

type Key = Pick<LocalKiroGraphics, 'startedAt' | 'turnId'>
type Turn = Key & { cell: HTMLElement; bytes: number; dispose(): void }

// Session and PTY are the notebook scope. Break millisecond ties deterministically within it.
function compare(a: Key, b: Key): number {
  return a.startedAt - b.startedAt || (a.turnId < b.turnId ? -1 : a.turnId > b.turnId ? 1 : 0)
}

function payloadBytes(reply: LocalKiroGraphics): number {
  let chars =
    reply.markdown.length +
    reply.prompt.length +
    reply.ptyId.length +
    reply.turnId.length +
    reply.sessionId.length
  let bytes = 0
  for (const image of reply.images) {
    bytes += image.png.byteLength
    chars += image.alt.length
  }
  for (const file of reply.files ?? []) {
    chars += file.name.length
    if (file.kind === 'html') {
      chars += file.html.length
    } else {
      for (const sheet of file.sheets) {
        chars += sheet.name.length
        for (const row of sheet.rows) {
          for (const cell of row) {
            chars += cell.length
          }
        }
      }
    }
  }
  return bytes + 2 * chars
}

/** Completed local turns exist only for this bound pane, PTY and Kiro session. */
export function createKiroDelivery(d: Delivery) {
  let view: NotebookView | undefined
  const turns: Turn[] = []
  let bytes = 0
  let evictedThrough: Key | undefined
  let owner: string | null = null
  let sessionId: string | undefined
  let latestStart = 0
  let disposed = false

  function clear(): void {
    for (const turn of turns) {
      turn.dispose()
    }
    turns.length = 0
    bytes = 0
    evictedThrough = undefined
    sessionId = undefined
    latestStart = 0
    view?.dispose()
    view = undefined
  }

  function setOwner(ptyId: string | null): void {
    if (ptyId !== owner) {
      clear()
      owner = ptyId
    }
  }

  function receive(reply: LocalKiroGraphics): void {
    if (disposed || !d.host.isConnected || !d.accepts(reply.ptyId)) {
      return
    }
    setOwner(reply.ptyId)
    if (sessionId !== undefined && sessionId !== reply.sessionId) {
      if (reply.startedAt <= latestStart) {
        return
      }
      clear()
    }
    sessionId = reply.sessionId
    latestStart = Math.max(latestStart, reply.startedAt)
    if (
      (evictedThrough && compare(reply, evictedThrough) <= 0) ||
      turns.some((turn) => compare(turn, reply) === 0)
    ) {
      return
    }
    if (!view) {
      const live = d.host.querySelector<HTMLElement>(':scope > .xterm-container')
      if (!live) {
        return
      }
      view = createNotebookView(d.host, live, d.focus)
    }
    const follow = view.shouldFollow()
    const index = turns.findIndex((turn) => compare(turn, reply) > 0)
    const size = payloadBytes(reply)
    const { cell, dispose } = view.insert(reply, turns[index]?.cell)
    turns.splice(index === -1 ? turns.length : index, 0, {
      startedAt: reply.startedAt,
      turnId: reply.turnId,
      bytes: size,
      cell,
      dispose
    })
    bytes += size
    while (bytes > MAX_BYTES || turns.length > MAX_TURNS) {
      const oldest = turns.shift()!
      bytes -= oldest.bytes
      evictedThrough = { startedAt: oldest.startedAt, turnId: oldest.turnId }
      oldest.dispose()
      view.showEviction()
    }
    if (follow) {
      view.showLive()
    }
  }

  return {
    setOwner,
    receive,
    showLive: () => view?.showLive(),
    dispose() {
      disposed = true
      setOwner(null)
    }
  }
}
