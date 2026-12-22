// Ephemeral main-to-owner-window payload. PNGs are validated in the local workspace;
// the sandbox has no API for fetching an arbitrary path.
export type KiroReplyImage = { alt: string; png: Uint8Array }
export type LocalKiroGraphics = {
  ptyId: string
  sessionId: string
  turnId: string
  markdown: string
  images: KiroReplyImage[]
}

export const LOCAL_KIRO_GRAPHICS_SUBSCRIBE = 'ternLab:subscribeKiroGraphics'
export const LOCAL_KIRO_GRAPHICS_UNSUBSCRIBE = 'ternLab:unsubscribeKiroGraphics'

export function localKiroGraphicsChannel(paneKey: string): string {
  return `ternLab:kiroGraphics:${paneKey}`
}
