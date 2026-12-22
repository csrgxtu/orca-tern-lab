import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { extname, isAbsolute, resolve } from 'node:path'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { KiroReplyImage } from '../../shared/agent-status/contracts/local-kiro-graphics'
import { readNodeFileHandleWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { isDescendantOrEqualExact as within } from '../filesystem/local-file-io/filesystem-path-containment'

const parser = unified().use(remarkParse).freeze()
const LIMIT = 4 * 1024 * 1024
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** Only a static, bounded PNG. Avoid passing embedded profiles, text, animation or trailers to the UI. */
function pngPixels(bytes: Buffer): Uint8Array | null {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(SIGNATURE) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('latin1', 12, 16) !== 'IHDR'
  ) {
    return null
  }
  const w = bytes.readUInt32BE(16),
    h = bytes.readUInt32BE(20)
  if (!w || !h || w > 8192 || h > 8192 || w * h > 16_000_000) {
    return null
  }
  const keep: Buffer[] = [SIGNATURE]
  let hasData = false
  for (let offset = 8, count = 0; offset + 12 <= bytes.length && count < 4096; count++) {
    const n = bytes.readUInt32BE(offset),
      end = offset + n + 12
    if (end > bytes.length) {
      return null
    }
    const kind = bytes.toString('latin1', offset + 4, offset + 8)
    if ((kind === 'IHDR' && offset !== 8) || kind === 'acTL') {
      return null
    }
    if (kind === 'IDAT' && n) {
      hasData = true
    }
    if (['IHDR', 'IDAT', 'PLTE', 'tRNS', 'IEND'].includes(kind)) {
      keep.push(bytes.subarray(offset, end))
    }
    if (kind === 'IEND') {
      return n === 0 && hasData && end === bytes.length ? Buffer.concat(keep) : null
    }
    offset = end
  }
  return null
}

type ImageRef = { alt: string; path: string; start: number; end: number }

function references(markdown: string): ImageRef[] {
  // A label such as [image: chart] is terminal presentation, not a file path.
  if (markdown.length > 32768 || !markdown.includes('![')) {
    return []
  }
  const tree = parser.parse(markdown)
  const defs = new Map<string, string>()
  const refs: (Omit<ImageRef, 'path'> & { path?: string; identifier?: string })[] = []
  const walk = (node: Nodes): void => {
    if (node.type === 'definition') {
      if (!defs.has(node.identifier)) {
        defs.set(node.identifier, node.url)
      }
      return
    }
    if (node.type === 'image' || node.type === 'imageReference') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (refs.length < 12 && start !== undefined && end !== undefined) {
        refs.push({
          alt: (node.alt ?? '').slice(0, 256),
          start,
          end,
          ...(node.type === 'image' ? { path: node.url } : { identifier: node.identifier })
        })
      }
      return
    }
    if (node.type !== 'blockquote' && 'children' in node) {
      for (const child of node.children) {
        walk(child)
      }
    }
  }
  walk(tree)
  return refs.flatMap((ref) => {
    const path = ref.path ?? defs.get(ref.identifier ?? '')
    return path ? [{ alt: ref.alt, path, start: ref.start, end: ref.end }] : []
  })
}

async function readOne(
  src: string,
  root: string,
  cwd: string,
  limit: number
): Promise<Uint8Array | null> {
  // Never resolve a network, device or file URI. This desktop lab supports local POSIX workspaces.
  if (process.platform === 'win32' || src.length > 4096) {
    return null
  }
  const pathname = decodeURIComponent(src)
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(pathname) ||
    pathname.startsWith('//') ||
    pathname.includes('\\') ||
    /\p{Cc}/u.test(pathname) ||
    extname(pathname).toLowerCase() !== '.png'
  ) {
    return null
  }
  const candidate = resolve(cwd, pathname)
  if (!within(candidate, root)) {
    return null
  }
  const canonical = await realpath(candidate)
  if (!within(canonical, root)) {
    return null
  }
  const prior = await lstat(canonical, { bigint: true })
  if (
    !prior.isFile() ||
    prior.size < 45n ||
    prior.size > BigInt(limit) ||
    prior.ino === 0n ||
    prior.nlink !== 1n
  ) {
    return null
  }
  const handle = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  )
  try {
    const opened = await handle.stat({ bigint: true })
    if (
      !opened.isFile() ||
      opened.ino !== prior.ino ||
      opened.dev !== prior.dev ||
      opened.ctimeNs !== prior.ctimeNs ||
      (await realpath(candidate)) !== canonical
    ) {
      return null
    }
    const { buffer } = await readNodeFileHandleWithinLimit(handle, limit, { regularFileOnly: true })
    const end = await handle.stat({ bigint: true })
    return end.ctimeNs === opened.ctimeNs && end.size === opened.size ? pngPixels(buffer) : null
  } finally {
    await handle.close()
  }
}

export async function loadKiroReplyImages(
  markdown: string,
  workspaceRoot: string,
  cwd: string
): Promise<KiroReplyImage[]> {
  if (!isAbsolute(workspaceRoot) || !isAbsolute(cwd)) {
    return []
  }
  const refs = references(markdown)
  if (!refs.length) {
    return []
  }
  const [root, dir] = await Promise.all([realpath(workspaceRoot), realpath(cwd)])
  if (!within(dir, root)) {
    return []
  }
  const images: KiroReplyImage[] = []
  const seen = new Map<string, KiroReplyImage | null>()
  let remaining = LIMIT
  for (const ref of refs) {
    const loaded = seen.get(ref.path)
    if (loaded) {
      ;(loaded.alsoAt ??= []).push({ start: ref.start, end: ref.end })
      continue
    }
    if (images.length >= 3 || remaining < 45 || loaded === null) {
      continue
    }
    seen.set(ref.path, null)
    const png = await readOne(ref.path, root, dir, remaining).catch(() => null)
    if (png) {
      const image = { alt: ref.alt, png, sourceStart: ref.start, sourceEnd: ref.end }
      images.push(image)
      seen.set(ref.path, image)
      remaining -= png.byteLength
    }
  }
  return images
}
