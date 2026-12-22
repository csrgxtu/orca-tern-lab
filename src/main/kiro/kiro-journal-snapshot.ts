import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../shared/file-content/node-bounded-file-reader'

export function sameSnapshot(a: BigIntStats, b: BigIntStats): boolean {
  return (
    b.isFile() &&
    b.nlink === 1n &&
    a.ino === b.ino &&
    a.dev === b.dev &&
    a.size === b.size &&
    a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs
  )
}

export async function readSnapshot(path: string, limit: number, tail = false) {
  if ((await realpath(path)) !== path) {
    return undefined
  }
  const before = await lstat(path, { bigint: true })
  const size = Number(before.size)
  if (
    !before.isFile() ||
    before.nlink !== 1n ||
    size <= 0 ||
    !Number.isSafeInteger(size) ||
    (!tail && size > limit)
  ) {
    return undefined
  }
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    if (
      !sameSnapshot(before, await handle.stat({ bigint: true })) ||
      (await realpath(path)) !== path ||
      !sameSnapshot(before, await lstat(path, { bigint: true }))
    ) {
      return undefined
    }
    const offset = Math.max(0, size - limit)
    const { buffer } = await readNodeFileHandleWithinLimit(handle, limit, {
      regularFileOnly: true,
      window: { offset, length: size - offset }
    })
    return sameSnapshot(before, await handle.stat({ bigint: true }))
      ? { buffer, offset, path, before }
      : undefined
  } finally {
    await handle.close()
  }
}
