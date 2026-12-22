import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { readNodeFileHandleWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { isDescendantOrEqualExact as within } from '../filesystem/local-file-io/filesystem-path-containment'

const sensitive =
  /(?:^|[.\s_-])(?:secrets?|credentials?|passwords?|tokens?|api[-_ ]?keys?|private[-_ ]?keys?|id_(?:rsa|dsa|ecdsa|ed25519)|keychains?|vault|cookies?|env)(?:$|[.\s_-])/i

function unchanged(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino !== 0n && a.ino === b.ino && a.ctimeNs === b.ctimeNs
}

/** Read only a stable, single-link POSIX regular file. Root and cwd must already be canonical. */
export async function readKiroWorkspaceFile(
  pathname: string,
  root: string,
  cwd: string,
  limit: number
): Promise<Buffer | null> {
  if (
    process.platform === 'win32' ||
    !isAbsolute(root) ||
    !isAbsolute(cwd) ||
    !within(cwd, root) ||
    !pathname ||
    pathname.length > 4096 ||
    pathname.startsWith('//') ||
    /[:\\?#\p{Cc}\p{Cf}]/u.test(pathname)
  ) {
    return null
  }
  const candidate = resolve(cwd, pathname)
  if (!within(candidate, root) || candidate === root) {
    return null
  }
  const parts = relative(root, candidate).split('/')
  if (parts.length > 32 || parts.some((part) => part.startsWith('.') || sensitive.test(part))) {
    return null
  }
  try {
    // Following a checked pathname is not enough: a containing directory could be replaced.
    // Record the directory chain top-down and verify it in reverse after reading the pinned fd.
    const directories: { path: string; stat: BigIntStats }[] = []
    let dir = root
    for (let i = 0; i < parts.length; i++) {
      const stat = await lstat(dir, { bigint: true })
      if (!stat.isDirectory() || stat.ino === 0n) {
        return null
      }
      directories.push({ path: dir, stat })
      dir = join(dir, parts[i]!)
    }
    const before = await lstat(candidate, { bigint: true })
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.size === 0n ||
      before.size > BigInt(limit) ||
      before.dev !== directories[0]!.stat.dev ||
      (await realpath(candidate)) !== candidate
    ) {
      return null
    }
    const handle = await open(
      candidate,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      const opened = await handle.stat({ bigint: true })
      if (!unchanged(before, opened) || !opened.isFile() || opened.nlink !== 1n) {
        return null
      }
      directories.reverse()
      for (const ancestor of directories) {
        if (!unchanged(ancestor.stat, await lstat(ancestor.path, { bigint: true }))) {
          return null
        }
      }
      const { buffer } = await readNodeFileHandleWithinLimit(handle, limit, {
        regularFileOnly: true
      })
      if (
        BigInt(buffer.length) !== opened.size ||
        !unchanged(opened, await handle.stat({ bigint: true })) ||
        !unchanged(opened, await lstat(candidate, { bigint: true })) ||
        (await realpath(candidate)) !== candidate
      ) {
        return null
      }
      for (const ancestor of directories) {
        if (!unchanged(ancestor.stat, await lstat(ancestor.path, { bigint: true }))) {
          return null
        }
      }
      return buffer
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}
