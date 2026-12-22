import type { KiroReplyImage } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import './tern-lab-kiro-images.css'

export type KiroImageStrip = {
  show(images: readonly KiroReplyImage[]): void
  dispose(): void
}

/** One reply, not a second transcript. Only main's validated PNG bytes become image URLs. */
export function createKiroImageStrip(host: HTMLElement, returnFocus: () => void): KiroImageStrip {
  const doc = host.ownerDocument
  const strip = doc.createElement('section')
  strip.dataset.ternKiroImages = ''
  strip.setAttribute('aria-label', 'Kiro reply images')
  const header = doc.createElement('header')
  const label = doc.createElement('span')
  const dismiss = doc.createElement('button')
  dismiss.type = 'button'
  dismiss.textContent = 'Dismiss'
  dismiss.setAttribute('aria-label', 'Dismiss reply images')
  const gallery = doc.createElement('div')
  header.append(label, dismiss)
  strip.append(header, gallery)

  function releaseImages(): void {
    for (const image of gallery.querySelectorAll('img')) {
      URL.revokeObjectURL(image.src)
    }
    gallery.replaceChildren()
  }
  function dispose(): void {
    strip.remove()
    releaseImages()
  }
  function hide(): void {
    const hadFocus = strip.contains(doc.activeElement)
    dispose()
    if (hadFocus) {
      returnFocus()
    }
  }
  // A pointer dismissal must not blur the typing iframe. Keyboard users can still tab to Dismiss.
  strip.onmousedown = (event) => event.preventDefault()
  dismiss.onclick = hide

  function show(images: readonly KiroReplyImage[]): void {
    if (
      !images.length ||
      images.length > 3 ||
      images.reduce((n, i) => n + i.png.byteLength, 0) > 4 * 1024 * 1024
    ) {
      hide()
      return
    }
    releaseImages()
    try {
      for (const { png, alt } of images) {
        const image = doc.createElement('img')
        image.alt = alt || 'Kiro reply image'
        image.draggable = false
        image.decoding = 'async'
        // Pass just the view (an IPC Uint8Array may not cover its entire buffer).
        const bytes =
          png.buffer instanceof ArrayBuffer
            ? new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
            : new Uint8Array(png)
        image.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
        gallery.append(image)
      }
      label.textContent =
        images.length === 1 ? 'Kiro reply image' : `Kiro reply images (${images.length})`
      gallery.scrollLeft = 0
      if (!strip.parentElement) {
        // Never move or reparent the browsing context: its live grid owns the composer and focus.
        host.prepend(strip)
      }
    } catch {
      hide()
    }
  }
  return { show, dispose }
}
