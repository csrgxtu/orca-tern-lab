// This file is embedded in the opaque terminal guest. In Tern 1.0.1 a kept
// flow surface has real web-block geometry but its scrollback copy has no live
// webview. Activate one Chromium frame at that node, never in a separate pane.
export function bindInlineWeb(canvas, origins, focusTerminal) {
  const selector = '[id^="stencil-a11y-"][role="button"][aria-description][aria-label]'
  let live = null
  let queued = 0
  function targetOf(node) {
    const label = node.getAttribute('aria-label') ?? ''
    // The producer uses the canonical full URL as the web node title; labels
    // may be localized. A quoted/code URL alone never becomes a webpage.
    const match = /(?:^|\s)(https?:\/\/[^\s]+)$/.exec(label)
    if (!match || match[1].length > 4096) {
      return null
    }
    const url = URL.parse(match[1])
    return url &&
      !url.username &&
      !url.password &&
      origins.includes(url.origin) &&
      url.href === match[1]
      ? url
      : null
  }
  function hide(refocus = false) {
    if (!live) {
      return
    }
    const old = live
    live = null
    old.observer.disconnect()
    old.resize.disconnect()
    if (queued) {
      cancelAnimationFrame(queued)
    }
    queued = 0
    old.box.remove()
    if (refocus) {
      focusTerminal()
    }
  }
  function place() {
    queued = 0
    if (!live) {
      return
    }
    const { anchor, box, url } = live
    const r = anchor.getBoundingClientRect()
    if (
      !anchor.isConnected ||
      targetOf(anchor)?.href !== url.href ||
      r.width < 8 ||
      r.height < 8 ||
      r.bottom <= 0 ||
      r.top >= innerHeight ||
      r.right <= 0 ||
      r.left >= innerWidth
    ) {
      hide()
      return
    }
    box.style.left = `${r.left}px`
    box.style.top = `${r.top}px`
    box.style.width = `${r.width}px`
    box.style.height = `${r.height}px`
  }
  function schedule() {
    if (live && !queued) {
      queued = requestAnimationFrame(place)
    }
  }
  function open(anchor, url) {
    const frame = document.createElement('iframe')
    if (!('credentialless' in frame)) {
      return
    }
    hide()
    const box = document.createElement('section')
    box.dataset.ternGraphicWeb = ''
    box.style.cssText =
      'position:fixed;z-index:8;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;border:1px solid #909090;background:Canvas;color:CanvasText'
    const bar = document.createElement('div')
    bar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px;padding:0 6px;font:12px system-ui'
    const title = document.createElement('span')
    title.textContent = url.origin
    const back = document.createElement('button')
    back.type = 'button'
    back.textContent = 'Return to terminal'
    back.onclick = () => hide(true)
    bar.append(title, back)
    frame.sandbox.add('allow-scripts')
    frame.credentialless = true
    frame.referrerPolicy = 'no-referrer'
    frame.title = `Inline page: ${url.origin}`
    frame.allow = (document.featurePolicy?.features() ?? []).map((f) => `${f} 'none'`).join('; ')
    frame.style.cssText = 'display:block;flex:1;min-height:0;width:100%;border:0;background:white'
    const tree = anchor.closest('[role="main"], main') ?? anchor.parentElement?.parentElement
    if (!tree) {
      return
    }
    const observer = new MutationObserver(schedule)
    // Observe the a11y geometry only, not our own styles (which would loop).
    observer.observe(tree, { subtree: true, attributes: true, childList: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(canvas)
    resize.observe(anchor)
    live = { anchor, url, box, observer, resize }
    box.append(bar, frame)
    document.body.append(box)
    place()
    if (live) {
      frame.src = url.href
    }
  }
  function atPointer(event) {
    if (event.target !== canvas || !event.isTrusted || event.button !== 0) {
      return
    }
    if (live) {
      hide()
    }
    for (const anchor of document.querySelectorAll(selector)) {
      const url = targetOf(anchor)
      if (!url) {
        continue
      }
      const r = anchor.getBoundingClientRect()
      if (
        event.clientX >= r.left &&
        event.clientX < r.right &&
        event.clientY >= r.top &&
        event.clientY < r.bottom
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        open(anchor, url)
        return
      }
    }
  }
  addEventListener('pointerdown', atPointer, true)
  addEventListener('pagehide', () => hide(), { once: true })
  canvas.addEventListener('wheel', schedule, { passive: true })
  return () => hide()
}
