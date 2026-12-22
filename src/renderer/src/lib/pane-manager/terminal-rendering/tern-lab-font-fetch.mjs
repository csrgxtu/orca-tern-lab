// Installed only in the opaque Tern guest, before loading its WASM glue. Tern 1.0.1
// requests the pinned standalone face via Window.fetch and verifies its bytes before shaping.
export function installTernFontFetch(guest, pinnedUrl, requestFace) {
  const original = guest.fetch.bind(guest)
  let face
  guest.fetch = (input, init) => {
    const request = input instanceof Request ? input : null
    const url = request ? request.url : input instanceof URL ? input.href : input
    const method = init?.method ?? request?.method ?? 'GET'
    if (url === pinnedUrl && method === 'GET' && !init?.body && !request?.body) {
      // No input, URL, or terminal characters are passed to the host. Each consumer
      // gets a fresh response backed by the same immutable verified blob.
      face ??= requestFace()
      return face.then((font) => new Response(font))
    }
    // All other requests stay subject to the original connect-src 'none' policy.
    return original(input, init)
  }
}
