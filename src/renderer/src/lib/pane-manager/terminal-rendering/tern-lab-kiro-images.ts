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
  let heightPercent = 35
  const sizeButtons = [-5, 5].map((step) => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.textContent = step < 0 ? '−' : '+'
    button.title = step < 0 ? 'Reduce image height' : 'Increase image height'
    button.setAttribute('aria-label', button.title)
    button.onclick = () => {
      heightPercent = Math.max(20, Math.min(50, heightPercent + step))
      host.style.setProperty('--kiro-strip-height', `${heightPercent}%`)
    }
    return button
  })
  const gallery = doc.createElement('div')
  header.append(label, dismiss, ...sizeButtons)
  strip.append(header, gallery)

  function releaseImages(): void {
    for (const image of gallery.querySelectorAll('img')) {
      URL.revokeObjectURL(image.src)
    }
    gallery.replaceChildren()
  }
  function dispose(): void {
    strip.remove()
    host.style.removeProperty('--kiro-strip-height')
    heightPercent = 35
    releaseImages()
  }
  function hide(): void {
    const hadFocus = strip.contains(doc.activeElement)
    dispose()
    if (hadFocus) {
      returnFocus()
    }
  }
  // Pointer controls leave typing focus in the current renderer; keyboard users can tab to them.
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
        // Neither the live xterm element nor the Tern iframe may be reparented.
        host.append(strip)
      }
    } catch {
      hide()
    }
  }
  return { show, dispose }
}
