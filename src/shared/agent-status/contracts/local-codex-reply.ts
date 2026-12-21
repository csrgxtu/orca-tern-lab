// Ephemeral owner-window delivery only. This is not a status row, snapshot, or PTY stream.
export type LocalCodexReply = {
  ptyId: string
  sessionId: string
  turnId: string
  markdown: string
}

export function localCodexReplyChannel(paneKey: string): string {
  return `ternLab:codexReply:${paneKey}`
}
