import { isValidDnsName } from '../../../../../shared/browser/navigation/scheme-less-host-port'

const loopback = '127.0.0.1'
// Check the raw authority before WHATWG URL parsing can erase empty credentials,
// decode a host, or turn a hex, octal, short, or integer IPv4 address into a dotted quad.
const authority = /^https?:\/\/([a-z0-9.-]+)(?::[1-9]\d{0,4})?(?=[/?#]|$)/i

function blockedLoopbackPort(port: number): boolean {
  return (
    port < 1024 ||
    port === 6768 ||
    port === 6769 ||
    port === 9222 ||
    port === 9229 ||
    (port >= 9333 && port <= 9532) ||
    (port >= 15200 && port <= 15399)
  )
}

function parseWebUrl(value: string, kind: 'origin' | 'navigation'): URL | null {
  if (/[\s\\\p{Cc}]/u.test(value)) {
    return null
  }
  const match = authority.exec(value)
  if (!match || (kind === 'origin' && match[0] !== value)) {
    return null
  }
  const url = URL.parse(value)
  if (!url || url.hostname !== match[1]?.toLowerCase()) {
    return null
  }
  if (url.hostname === loopback) {
    // An absent port (including an explicit default port) is also privileged.
    return blockedLoopbackPort(Number(url.port)) ? null : url
  }
  // Accept only explicit ASCII DNS names for remote HTTPS, never single labels,
  // IP literals, wildcard binds, or special-use localhost aliases. The launcher
  // trusts the named HTTPS service and its DNS; this is not an IP/network ACL.
  return url.protocol === 'https:' &&
    /\.[a-z][a-z0-9-]*$/.test(url.hostname) &&
    !url.hostname.endsWith('.localhost') &&
    isValidDnsName(url.hostname)
    ? url
    : null
}

/**
 * Parse ORCA_TERN_WEB_ORIGINS at launch. Ignore blank entries; one nonblank
 * invalid or forbidden entry disables the whole list. Origins have no trailing slash.
 * Only these serialized origins belong in frame-src; use 'none' for an empty list.
 */
export function getTernWebOrigins(config: string | undefined, rendererOrigin: string): string[] {
  if (!config) {
    return []
  }
  const renderer = URL.parse(rendererOrigin)
  if (!renderer || !['http:', 'https:'].includes(renderer.protocol)) {
    return []
  }
  const origins = new Set<string>()
  for (const entry of config.split(',')) {
    const value = entry.trim()
    if (!value) {
      continue
    }
    const url = parseWebUrl(value, 'origin')
    // Reserve the renderer port on loopback regardless of its hostname or scheme.
    if (
      !url ||
      url.origin === renderer.origin ||
      (url.hostname === loopback && url.port === renderer.port)
    ) {
      return []
    }
    origins.add(url.origin)
    if (url.protocol === 'http:') {
      // CSP host-sources can match secure upgrades. Authorize that exact pair
      // explicitly; the loopback port is nondefault for both schemes.
      origins.add(`https://${url.host}`)
    }
  }
  return [...origins]
}

/** Check an initial navigation. The embedding document must enforce frame-src for redirects. */
export function allowedTernWebUrl(value: string, origins: readonly string[]): string | null {
  const url = parseWebUrl(value, 'navigation')
  return url && origins.includes(url.origin) ? url.href : null
}
