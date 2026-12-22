// Executed only as a module in the opaque srcdoc, never imported into Orca.
const bootstrap = document.getElementById('bootstrap')
const canvas = document.querySelector('canvas')
const { port1: port, port2 } = new MessageChannel()
parent.postMessage(bootstrap.nonce, bootstrap.dataset.parent, [port2])
bootstrap.remove()

let surface
const returnToGrid = () => {
  surface?.focus()
  const input = [...document.querySelectorAll('textarea')].find((el) => el.tabIndex === -1)
  ;(input ?? canvas).focus({ preventScroll: true })
}
bindInlineWeb(canvas, (bootstrap.dataset.origins ?? '').split(' ').filter(Boolean), returnToGrid)
let mounting = false
let failed = false
function fail(reason) {
  if (failed) {
    return
  }
  failed = true
  port.postMessage({ type: 'failure', reason })
}
addEventListener('error', () => fail('Tern guest script failed'))
addEventListener('unhandledrejection', () => fail('Tern guest operation failed'))
canvas.addEventListener('stencil-crash', () => fail('Tern canvas crashed'))
addEventListener(
  'pagehide',
  () => {
    fail('Tern frame was unloaded')
    port.close()
    surface?.unmount()
  },
  { once: true }
)

// onWrite mixes keystrokes, terminal replies and arbitrary TSP events. Authorize
// one exact byte sequence per trusted keydown, not a time window of arbitrary writes.
const keys = Object.freeze({
  Enter: '\r',
  Backspace: '\x7f',
  Tab: '\t',
  Escape: '\x1b',
  Delete: '\x1b[3~',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowLeft: '\x1b[D',
  ArrowRight: '\x1b[C',
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~'
})
const encoder = new TextEncoder()
const pendingKeys = []
addEventListener(
  'keydown',
  (event) => {
    if (!surface || !event.isTrusted || event.isComposing || event.metaKey || event.altKey) {
      return
    }
    if (event.target !== canvas && !(event.target instanceof HTMLTextAreaElement)) {
      return
    }
    const key = event.key
    let text
    if (event.ctrlKey) {
      if (!/^[a-z]$/i.test(key)) {
        return
      }
      text = String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64)
    } else {
      text = Object.hasOwn(keys, key) ? keys[key] : [...key].length === 1 ? key : null
    }
    if (text) {
      if (pendingKeys.length >= 32) {
        pendingKeys.shift()
      }
      pendingKeys.push({ bytes: encoder.encode(text), expires: performance.now() + 1000 })
    }
  },
  true
)
addEventListener('blur', () => {
  pendingKeys.length = 0
})
function onWrite(bytes) {
  if (!bytes.length || bytes.length > 8 || !document.hasFocus()) {
    return
  }
  const now = performance.now()
  while (pendingKeys.length && pendingKeys[0].expires < now) {
    pendingKeys.shift()
  }
  const i = pendingKeys.findIndex(
    (key) => key.bytes.length === bytes.length && key.bytes.every((b, j) => bytes[j] === b)
  )
  if (i !== -1) {
    pendingKeys.splice(i, 1)
    port.postMessage({ type: 'write', bytes })
  }
}
// Clipboard and drop bypass the privileged renderer's confirmation UI.
for (const name of ['paste', 'drop', 'dragover']) {
  addEventListener(
    name,
    (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
    },
    true
  )
}
canvas.addEventListener(
  'pointerdown',
  (event) => {
    if (surface && event.isTrusted && event.isPrimary && event.button === 0) {
      port.postMessage({ type: 'pointer' })
    }
  },
  true
)
function onResize(cols, rows) {
  port.postMessage({ type: 'resize', cols, rows })
}

let acceptCjkFace

async function mount(js, wasm, cjkCatalogUrl) {
  if (self.origin !== 'null' || 'api' in window || 'require' in window || 'process' in window) {
    throw new Error('Tern requires an opaque frame without a preload')
  }
  if (!navigator.gpu) {
    throw new Error('WebGPU is unavailable in the Tern sandbox')
  }
  installTernFontFetch(
    self,
    cjkCatalogUrl,
    () =>
      new Promise((resolve) => {
        acceptCjkFace = resolve
        port.postMessage({ type: 'need-cjk' })
      })
  )
  const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }))
  let module
  try {
    module = await import(url)
  } finally {
    URL.revokeObjectURL(url)
  }
  // No further scripts or modules may load once the verified glue is imported.
  const policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "script-src 'wasm-unsafe-eval'"
  document.head.append(policy)
  await module.default({ module_or_path: wasm })
  surface = await module.mountSurface(canvas, { onWrite, onResize, onOpenUrl() {} })
  port.postMessage({ type: 'ready' })
  surface.onResize(onResize)
}

let chunks = 0
let size = 0
port.onmessageerror = () => fail('Unreadable Tern host message')
port.onmessage = async ({ data }) => {
  if (failed) {
    return
  }
  try {
    if (data.type === 'mount' && !mounting) {
      mounting = true
      await mount(data.js, data.wasm, data.cjkCatalogUrl)
    } else if (data.type === 'cjk-face' && acceptCjkFace && data.font instanceof Blob) {
      acceptCjkFace(data.font)
      acceptCjkFace = undefined
    } else if (surface && data.type === 'feed') {
      surface.feedRaw(data.bytes)
      size += data.bytes.byteLength
      if (++chunks === 1) {
        requestAnimationFrame(() => {
          port.postMessage({ type: 'consumed', chunks, bytes: size })
          chunks = 0
          size = 0
        })
      }
    } else if (surface && data.type === 'focus') {
      returnToGrid()
    } else {
      fail('Unexpected Tern host message')
    }
  } catch (error) {
    fail(error instanceof Error ? error.message.slice(0, 256) : 'Tern operation failed')
  }
}
