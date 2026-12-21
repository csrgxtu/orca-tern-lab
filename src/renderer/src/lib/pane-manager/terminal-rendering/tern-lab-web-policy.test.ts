import { describe, expect, it } from 'vitest'
import { allowedTernWebUrl, getTernWebOrigins } from './tern-lab-web-policy'

const renderer = 'http://localhost:5173'
const local = 'http://127.0.0.1:4173'
const upgrade = 'https://127.0.0.1:4173'
const remote = 'https://preview.example'

describe('getTernWebOrigins', () => {
  it('ignores blank entries, normalizes and deduplicates without broadening host or port', () => {
    expect(getTernWebOrigins(undefined, renderer)).toEqual([])
    expect(getTernWebOrigins(' , , ', renderer)).toEqual([])
    expect(
      getTernWebOrigins(` , HTTPS://PREVIEW.EXAMPLE:443, ${local}, ${upgrade}, ${remote}`, renderer)
    ).toEqual([remote, local, upgrade])
    expect(getTernWebOrigins(upgrade, renderer)).toEqual([upgrade])
    expect(getTernWebOrigins(local, 'null')).toEqual([])
  })

  it.each([
    '*',
    'https:',
    'https://*.example',
    'http://preview.example',
    'https://devbox',
    'https://dev.localhost',
    'https://bad_label.example',
    'https://preview.example.',
    'https://preview.example:*',
    'https://preview.example:1000-2000',
    'https://preview.example:65536',
    'https://preview.example:0443',
    'https://user@preview.example',
    'https://@preview.example',
    `${remote}/`,
    `${remote}/part/..`,
    `${remote}?`,
    `${remote}#`,
    `${remote};img-src`,
    `${remote}"`,
    `${remote} https://other.example`,
    'https://pre\nview.example',
    'http://localhost:4173',
    'https://0.0.0.0:4173',
    'http://[::1]:4173'
  ])('fails the entire config for a nonempty invalid entry: %j', (value) => {
    expect(getTernWebOrigins(`${remote},${value}`, renderer)).toEqual([])
  })

  it.each(['localhost', '127.0.0.1', '127.0.0.2', '[::1]', '[::ffff:7f00:1]'])(
    'reserves the renderer port even across scheme or loopback alias: %s',
    (host) => {
      expect(getTernWebOrigins(local, `https://${host}:4173`)).toEqual([])
    }
  )

  it('rejects the renderer origin itself', () => {
    expect(getTernWebOrigins(`${remote}:443`, remote)).toEqual([])
  })

  it('denies privileged and control ports for both loopback schemes, including range endpoints', () => {
    for (const port of [
      0, 80, 443, 1023, 6768, 6769, 9222, 9229, 9333, 9400, 9532, 15200, 15300, 15399
    ]) {
      for (const scheme of ['http', 'https']) {
        expect(getTernWebOrigins(`${scheme}://127.0.0.1:${port}`, renderer)).toEqual([])
      }
    }
    for (const port of [1024, 9332, 9533, 15199, 15400, 65535]) {
      const origin = `https://127.0.0.1:${port}`
      expect(getTernWebOrigins(origin, renderer)).toEqual([origin])
    }
  })
})

it.each([
  '127.1',
  '2130706433',
  '0177.0.0.1',
  '0x7f.1',
  '127.0.0.01',
  '127.0.0.1.',
  '%31%32%37.0.0.1'
])('rejects alternate IPv4 spelling %s before URL normalization at either boundary', (host) => {
  const value = `http://${host}:4173`
  expect(getTernWebOrigins(value, renderer)).toEqual([])
  expect(allowedTernWebUrl(`${value}/`, [local])).toBeNull()
})

describe('allowedTernWebUrl', () => {
  const origins = getTernWebOrigins(`${local},${remote}`, renderer)

  it('preserves the allowed URL including encoded path, query, and fragment', () => {
    const suffix = '/a%2Fb?x=one%20two&next=https://other.example/#section'
    expect(allowedTernWebUrl(`HTTPS://PREVIEW.EXAMPLE:443${suffix}`, origins)).toBe(
      `${remote}${suffix}`
    )
    expect(allowedTernWebUrl(local, origins)).toBe(`${local}/`)
    expect(allowedTernWebUrl(upgrade, origins)).toBe(`${upgrade}/`)
    expect(allowedTernWebUrl(remote, [])).toBeNull()
  })

  it.each([
    '/relative',
    '//preview.example/',
    'https:preview.example/',
    'https:///preview.example/',
    'https://preview.example.other/',
    `${remote}:8443`,
    'https://127.0.0.1:4174',
    'https://user:pass@preview.example/',
    'https://@preview.example/',
    'https://%70review.example/',
    `${remote}/a b`,
    `${remote}/a\tb`,
    `${remote}\\other.example`,
    'http://preview.example/',
    `blob:${remote}/id`,
    'javascript:void(0)',
    'file:///tmp/index.html',
    'data:text/html,no'
  ])('rejects an off-origin, ambiguous, or non-web navigation: %j', (value) => {
    expect(allowedTernWebUrl(value, origins)).toBeNull()
  })
})
