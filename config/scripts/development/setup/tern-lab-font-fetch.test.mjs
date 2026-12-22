import { expect, it, vi } from 'vitest'
import { installTernFontFetch } from '../../../../src/renderer/src/lib/pane-manager/terminal-rendering/tern-lab-font-fetch.mjs'

const url = 'https://fonts.example/cjk.otf'

it('provides independent local responses to concurrent Tern requests without making a network request', async () => {
  const network = vi.fn(() => {
    throw new Error('external network not available')
  })
  const guest = { fetch: network }
  const load = vi.fn(async () => new Blob([Uint8Array.of(1, 2, 3)], { type: 'font/otf' }))
  installTernFontFetch(guest, url, load)
  expect(load).not.toHaveBeenCalled()
  const responses = await Promise.all([
    guest.fetch(new Request(url)),
    guest.fetch(new Request(url))
  ])
  for (const response of responses) {
    expect(response.ok).toBe(true)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3))
  }
  expect(load.mock.calls).toEqual([[]])
  expect(network).not.toHaveBeenCalled()
})

it('never requests host bytes for other origins, query parameters or non-GET requests', async () => {
  const blocked = new TypeError('blocked by sandbox CSP')
  const guest = {
    fetch: vi.fn(async () => {
      throw blocked
    })
  }
  const load = vi.fn()
  installTernFontFetch(guest, url, load)
  await expect(guest.fetch(`${url}?chars=test`)).rejects.toThrow('blocked')
  await expect(guest.fetch('https://another.example/cjk.otf')).rejects.toThrow('blocked')
  await expect(guest.fetch(new Request(url, { method: 'POST', body: 'x' }))).rejects.toThrow(
    'blocked'
  )
  expect(load).not.toHaveBeenCalled()
})
