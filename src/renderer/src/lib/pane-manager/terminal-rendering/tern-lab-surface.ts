import guestScript from './tern-lab-guest.js?raw'
import inlineWebScript from './tern-lab-inline-web.mjs?raw'
import { getTernWebOrigins } from './tern-lab-web-policy'

type SurfaceHooks = {
  onWrite(bytes: Uint8Array): void
  onResize(cols: number, rows: number): void
  onFailure(reason: string): void
  onPointerDown?(): void
  signal?: AbortSignal
}

export type TernLabSurface = {
  feed(bytes: Uint8Array): void
  focus(): void
  dispose(): void
}

// Exact release bytes; neither the PTY nor the guest can select a URL.
const assets = {
  'stencil_tern_web.js': [
    127624,
    'd66c700ea7e60bedb260c6a8f165e60bd50db1c471c972f1da21c017368db8cc'
  ],
  'stencil_tern_web_bg.wasm': [
    119889332,
    '8af523f995d8130a0e4c1c74e9ba6e36f8f59edfa33475060598193d7ed4b399'
  ]
} as const

async function loadAsset(name: keyof typeof assets, signal: AbortSignal): Promise<ArrayBuffer> {
  const [size, digest] = assets[name]
  const url = new URL(`/tern-lab/${name}`, location.origin)
  const response = await fetch(url, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal
  })
  if (!response.ok || !response.body) {
    throw new Error(`Cannot load local Tern asset ${name}`)
  }
  const reader = response.body.getReader()
  const bytes = new Uint8Array(size)
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    if (value.length > size - offset) {
      throw new Error(`Oversized Tern asset: ${name}`)
    }
    bytes.set(value, offset)
    offset += value.length
  }
  if (offset !== size) {
    throw new Error(`Wrong Tern asset length: ${name}`)
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') !== digest) {
    throw new Error(`Wrong Tern asset SHA-256: ${name}`)
  }
  return bytes.buffer
}

function sandboxFrame(nonce: string): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  frame.title = 'Tern terminal (local lab)'
  frame.sandbox.add('allow-scripts')
  frame.allow = "webgpu *; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'"
  frame.referrerPolicy = 'no-referrer'
  // A credentialless ancestor also isolates Tern's native transcript web iframes.
  // On engines without that boundary keep all network frames disabled.
  const origins =
    'credentialless' in frame
      ? getTernWebOrigins(import.meta.env.VITE_ORCA_TERN_WEB_ORIGINS, location.origin)
      : []
  if (origins.length) {
    frame.setAttribute('credentialless', '')
  }
  const frameSources = origins.length ? origins.join(' ') : "'none'"
  frame.style.cssText = 'display:block;border:0;width:100%;height:100%'
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none'; frame-src ${frameSources}; worker-src 'none'; base-uri 'none'; form-action 'none'">
    <style>html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden}body{position:relative}canvas{display:block;outline:none}</style>
    </head><body><canvas tabindex="0" aria-label="Tern terminal"></canvas>
    <script type="module" id="bootstrap" nonce="${nonce}" data-parent="${location.origin}" data-origins="${origins.join(' ')}">${inlineWebScript}\n${guestScript}</script></body></html>`
  return frame
}

function positiveInt(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

export function isTernLabEnabled(): boolean {
  if (
    !import.meta.env.DEV ||
    !globalThis.isSecureContext ||
    !['http:', 'https:'].includes(location.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  ) {
    return false
  }
  try {
    return localStorage.getItem('orca.ternLab') === '1'
  } catch {
    return false
  }
}

export async function mountTernLabSurface(
  host: HTMLElement,
  hooks: SurfaceHooks
): Promise<TernLabSurface> {
  if (!isTernLabEnabled()) {
    throw new Error('Tern requires the opt-in loopback development renderer')
  }
  if (!host.isConnected || host.ownerDocument !== document) {
    throw new Error('Tern needs a mounted host')
  }
  hooks.signal?.throwIfAborted()
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0')
  ).join('')
  const frame = sandboxFrame(nonce)
  const lifetime = new AbortController()
  const { signal } = lifetime
  let port: MessagePort | undefined
  let ready = false
  let pendingBytes = 0
  let pendingChunks = 0
  let timer: number | undefined
  function dispose(): void {
    lifetime.abort()
    window.clearTimeout(timer)
    port?.close()
    port = undefined
    frame.remove()
  }

  return new Promise<TernLabSurface>((resolve, reject) => {
    function fail(reason: string): void {
      if (signal.aborted) {
        return
      }
      lifetime.abort()
      try {
        if (ready) {
          hooks.onFailure(reason)
        } else {
          reject(new Error(reason))
        }
      } finally {
        dispose()
      }
    }
    function armDeadline(reason: string): void {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => fail(reason), 45_000)
    }
    const surface: TernLabSurface = {
      feed(bytes) {
        if (!port || !bytes.byteLength) {
          return
        }
        if (bytes.byteLength > 8 * 1024 * 1024 - pendingBytes || pendingChunks >= 2048) {
          fail('Tern output queue exceeded its limit')
          return
        }
        if (!pendingChunks) {
          armDeadline('Tern stopped consuming output')
        }
        pendingBytes += bytes.byteLength
        pendingChunks++
        // Do not detach the PTY writer's buffer or expose bytes outside its view.
        const copy = new Uint8Array(bytes)
        port.postMessage({ type: 'feed', bytes: copy }, [copy.buffer])
      },
      focus() {
        if (!port) {
          return
        }
        frame.focus({ preventScroll: true })
        port.postMessage({ type: 'focus' })
      },
      dispose
    }
    function receive({ data }: MessageEvent): void {
      if (signal.aborted) {
        return
      }
      try {
        switch (data?.type) {
          case 'ready':
            if (ready || !host.isConnected) {
              break
            }
            window.clearTimeout(timer)
            ready = true
            resolve(surface)
            return
          case 'failure':
            fail(typeof data.reason === 'string' ? data.reason.slice(0, 256) : 'Tern guest failed')
            return
          case 'resize':
            if (!positiveInt(data.cols, 1024) || !positiveInt(data.rows, 512)) {
              break
            }
            hooks.onResize(data.cols, data.rows)
            return
          case 'pointer':
            if (ready) {
              hooks.onPointerDown?.()
            }
            return
          case 'write':
            if (!(data.bytes instanceof Uint8Array) || !positiveInt(data.bytes.byteLength, 8)) {
              break
            }
            if (ready && document.activeElement === frame) {
              hooks.onWrite(data.bytes)
            }
            return
          case 'consumed':
            if (
              !positiveInt(data.bytes, pendingBytes) ||
              !positiveInt(data.chunks, pendingChunks)
            ) {
              break
            }
            pendingBytes -= data.bytes
            pendingChunks -= data.chunks
            if (!pendingChunks) {
              window.clearTimeout(timer)
            } else {
              armDeadline('Tern stopped consuming output')
            }
            return
        }
        fail('Unexpected Tern guest message')
      } catch {
        fail('Tern host callback failed')
      }
    }
    async function handshake(event: MessageEvent): Promise<void> {
      if (
        event.source !== frame.contentWindow ||
        event.origin !== 'null' ||
        event.data !== nonce ||
        event.ports.length !== 1 ||
        port
      ) {
        return
      }
      window.removeEventListener('message', handshake)
      port = event.ports[0]
      port.onmessage = receive
      port.onmessageerror = () => fail('Unreadable Tern message')
      port.addEventListener('close', () => fail('Tern guest channel closed'), { signal })
      try {
        const [js, wasm] = await Promise.all([
          loadAsset('stencil_tern_web.js', signal),
          loadAsset('stencil_tern_web_bg.wasm', signal)
        ])
        if (!signal.aborted) {
          port.postMessage({ type: 'mount', js, wasm }, [js, wasm])
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : 'Tern asset load failed')
      }
    }
    window.addEventListener('message', handshake, { signal })
    hooks.signal?.addEventListener('abort', () => fail('Tern mount cancelled'), {
      once: true,
      signal
    })
    frame.addEventListener('error', () => fail('Tern frame failed to load'), { signal })
    frame.addEventListener(
      'load',
      () => {
        frame.addEventListener('load', () => fail('Tern frame navigated'), { signal, once: true })
      },
      { signal, once: true }
    )
    armDeadline('Tern mount timed out')
    host.append(frame)
  })
}
