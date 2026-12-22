// Ephemeral main-to-owner-window payload. PNGs are validated in the local workspace;
// the sandbox has no API for fetching an arbitrary path.
export type KiroReplyImage = {
  alt: string
  png: Uint8Array
  sourceStart?: number
  sourceEnd?: number
  alsoAt?: { start: number; end: number }[]
}
export type KiroNotebookFile = { start: number; end: number; name: string } & (
  | { kind: 'html'; html: string }
  | { kind: 'sheet'; sheets: { name: string; rows: string[][] }[] }
)
export type LocalKiroGraphics = {
  ptyId: string
  sessionId: string
  turnId: string
  prompt: string
  startedAt: number
  markdown: string
  images: KiroReplyImage[]
  files?: KiroNotebookFile[]
}

export const LOCAL_KIRO_GRAPHICS_SUBSCRIBE = 'ternLab:subscribeKiroGraphics'
export const LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE = 'ternLab:unsubscribeKiroGraphics'

export function localKiroGraphicsChannel(paneKey: string): string {
  return `ternLab:kiroGraphics:${paneKey}`
}
