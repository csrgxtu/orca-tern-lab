import type { LocalKiroGraphics } from '../../../../../shared/agent-status/contracts/local-kiro-graphics'
import { mountKiroNotebookContent } from './kiro-notebook-content'
import './kiro-notebook-view.css'

export type NotebookView = {
  insert(reply: LocalKiroGraphics, before?: HTMLElement): { cell: HTMLElement; dispose(): void }
  shouldFollow(): boolean
  showLive(): void
  showEviction(): void
  dispose(): void
}

export function createNotebookView(
  host: HTMLElement,
  live: HTMLElement,
  focusLive: () => void
): NotebookView {
  const doc = host.ownerDocument
  const toolbar = doc.createElement('nav')
  toolbar.dataset.kiroControls = ''
  toolbar.dataset.panePreventTerminalFocus = ''
  toolbar.setAttribute('aria-label', 'Kiro notebook navigation')
  const title = doc.createElement('strong')
  title.textContent = 'Kiro notebook'
  const jump = doc.createElement('button')
  jump.type = 'button'
  jump.dataset.kiroShowLive = ''
  jump.textContent = 'Show live terminal'
  const toggle = doc.createElement('button')
  toggle.type = 'button'
  toggle.dataset.kiroModeToggle = ''
  toggle.textContent = 'Terminal only'
  toolbar.append(title, jump, toggle)
  const history = doc.createElement('section')
  history.setAttribute('aria-label', 'Completed Kiro turns')
  history.dataset.kiroHistory = ''
  history.dataset.panePreventTerminalFocus = ''
  history.tabIndex = 0
  const notice = doc.createElement('p')
  notice.dataset.kiroEviction = ''
  notice.textContent =
    'Earlier turns were removed to stay within the notebook limit (64 turns or 24 MiB).'
  notice.hidden = true
  history.append(notice)

  // The pane tree owns this node and its fit observer. Moving it would navigate the live iframe.
  host.dataset.kiroNotebook = 'notebook'
  live.dataset.kiroLive = ''
  live.before(toolbar, history)
  const abort = new AbortController()
  const { signal } = abort
  let following = true
  let bookmark: number | null = null
  let notebookPosition: number | null = null
  let lastFollowTop = 0

  function atEnd(): boolean {
    return host.scrollHeight - host.clientHeight - host.scrollTop <= 2
  }
  function shouldFollow(): boolean {
    return (
      !history.hidden && (atEnd() || (following && Math.abs(host.scrollTop - lastFollowTop) <= 2))
    )
  }
  function showLive(): void {
    if (signal.aborted || history.hidden) {
      return
    }
    following = true
    host.scrollTop = Math.max(0, host.scrollHeight - host.clientHeight)
    lastFollowTop = host.scrollTop
  }
  host.addEventListener(
    'scroll',
    () => {
      if (!history.hidden) {
        // scroll events are queued: a React commit can grow the sheet after our scrollTop
        // write but before its event. Only an actual move away cancels an existing follow.
        if (atEnd()) {
          following = true
          lastFollowTop = host.scrollTop
        } else if (Math.abs(host.scrollTop - lastFollowTop) > 2) {
          following = false
          bookmark = null
          jump.textContent = 'Show live terminal'
        }
      }
    },
    { signal, passive: true }
  )
  // Native scroll anchoring keeps visible content stable as earlier images load. Follow image
  // decoding/async rendering at the end only; a pending upward user scroll wins over resize.
  const observer = new ResizeObserver(() => {
    if (host.clientHeight > 0 && shouldFollow()) {
      showLive()
    }
  })
  observer.observe(history)
  observer.observe(host)

  toolbar.onmousedown = (event) => event.preventDefault()
  jump.onclick = () => {
    if (bookmark !== null && atEnd()) {
      history.focus({ preventScroll: true })
      host.scrollTop = bookmark
      bookmark = null
      following = atEnd()
      jump.textContent = 'Show live terminal'
    } else {
      bookmark = atEnd() ? null : host.scrollTop
      focusLive()
      showLive()
      jump.textContent = bookmark === null ? 'Show live terminal' : 'Back to reading'
    }
  }
  toggle.onclick = () => {
    if (!history.hidden) {
      notebookPosition = atEnd() ? null : host.scrollTop
      host.dataset.kiroNotebook = 'terminal'
      history.hidden = true
      jump.hidden = true
      title.textContent = 'Live terminal'
      toggle.textContent = 'Notebook'
      host.scrollTop = 0
      focusLive()
    } else {
      host.dataset.kiroNotebook = 'notebook'
      history.hidden = false
      jump.hidden = false
      title.textContent = 'Kiro notebook'
      toggle.textContent = 'Terminal only'
      if (notebookPosition === null) {
        showLive()
      } else {
        host.scrollTop = notebookPosition
        following = atEnd()
      }
    }
  }
  // xterm input is in this document. Tern input crosses a sandbox and uses the pane binding.
  live.addEventListener('keydown', showLive, { signal, capture: true })
  live.addEventListener('beforeinput', showLive, { signal, capture: true })
  live.addEventListener('paste', showLive, { signal, capture: true })

  function insert(reply: LocalKiroGraphics, before?: HTMLElement) {
    const cell = doc.createElement('article')
    cell.dataset.kiroTurn = ''
    cell.dataset.sessionId = reply.sessionId
    cell.dataset.turnId = reply.turnId
    cell.dataset.startedAt = String(reply.startedAt)
    const user = doc.createElement('h3')
    user.textContent = 'You'
    const prompt = doc.createElement('p')
    prompt.dataset.kiroPrompt = ''
    prompt.textContent = reply.prompt
    const assistant = doc.createElement('h3')
    assistant.textContent = 'Kiro'
    const output = doc.createElement('div')
    output.dataset.kiroOutput = ''
    cell.append(user, prompt, assistant, output)
    history.insertBefore(cell, before ?? null)
    const unmount = mountKiroNotebookContent(output, reply)
    return {
      cell,
      dispose() {
        unmount()
        cell.remove()
      }
    }
  }

  return {
    insert,
    showLive,
    // Measure before *any* insertion or eviction changes the scroll extent.
    shouldFollow,
    showEviction() {
      notice.hidden = false
    },
    dispose() {
      abort.abort()
      observer.disconnect()
      toolbar.remove()
      history.remove()
      delete host.dataset.kiroNotebook
      delete live.dataset.kiroLive
      host.scrollTop = 0
    }
  }
}
