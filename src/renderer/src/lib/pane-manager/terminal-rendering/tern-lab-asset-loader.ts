import cjk from '../../../../../../config/tern-lab-cjk.json'

export const cjkCatalogUrl = cjk.font.url
const assets = {
  'stencil_tern_web.js': [
    127624,
    'd66c700ea7e60bedb260c6a8f165e60bd50db1c471c972f1da21c017368db8cc'
  ],
  'stencil_tern_web_bg.wasm': [
    119889332,
    '8af523f995d8130a0e4c1c74e9ba6e36f8f59edfa33475060598193d7ed4b399'
  ],
  cjk: [cjk.font.size, cjk.font.sha256]
} as const

/** Exact release assets only; the guest cannot choose a URL or forward text to a font service. */
export async function loadAsset(
  name: keyof typeof assets,
  signal: AbortSignal
): Promise<ArrayBuffer> {
  const [size, digest] = assets[name]
  const file = name === 'cjk' ? cjk.font.name : name
  const response = await fetch(new URL(`/tern-lab/${file}`, location.origin), {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal
  })
  if (!response.ok || !response.body) {
    throw new Error(`Cannot load local Tern asset ${file}`)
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
      await reader.cancel()
      throw new Error(`Oversized Tern asset: ${file}`)
    }
    bytes.set(value, offset)
    offset += value.length
  }
  if (offset !== size) {
    throw new Error(`Wrong Tern asset length: ${file}`)
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') !== digest) {
    throw new Error(`Wrong Tern asset SHA-256: ${file}`)
  }
  return bytes.buffer
}

// Multiple CJK panes share one disk read and one immutable Blob in this window.
// Cancellation of one pane must not abort a request shared with another pane.
let localFace: Promise<Blob> | undefined
export function loadTernCjkFace(): Promise<Blob> {
  return (localFace ??= loadAsset('cjk', AbortSignal.timeout(15_000))
    .then((bytes) => new Blob([bytes], { type: 'font/otf' }))
    .catch((error) => {
      localFace = undefined
      throw error
    }))
}
