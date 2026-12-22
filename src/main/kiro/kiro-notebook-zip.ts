import { crc32 } from 'node:zlib'
import { Inflate } from 'fflate'

export const WORKBOOK_LIMIT = 2 * 1024 * 1024
const MAX_EXPANDED = 8 * 1024 * 1024
const MAX_PART = 1024 * 1024

type Member = { method: number; size: number; data: Buffer; crc: number }

/** A read-only index of classic single-disk ZIP members; never extract paths to disk. */
export function openKiroWorkbookZip(zip: Buffer): (name: string) => string | null {
  const invalid = (): never => {
    throw new Error('Unsupported or invalid workbook archive')
  }
  if (zip.length < 22 || zip.length > WORKBOOK_LIMIT || zip.readUInt32LE(0) !== 0x04034b50) {
    invalid()
  }
  const footer = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (
    footer === -1 ||
    footer + 22 > zip.length ||
    footer + 22 + zip.readUInt16LE(footer + 20) !== zip.length
  ) {
    invalid()
  }
  const count = zip.readUInt16LE(footer + 10)
  const directory = zip.readUInt32LE(footer + 16)
  if (
    zip.readUInt32LE(footer + 4) !== 0 ||
    zip.readUInt16LE(footer + 8) !== count ||
    !count ||
    count > 128 ||
    directory + zip.readUInt32LE(footer + 12) !== footer
  ) {
    invalid()
  }

  const members = new Map<string, Member>()
  let at = directory
  let advertised = 0
  for (let i = 0; i < count; i++) {
    if (
      at + 46 > footer ||
      zip.readUInt32LE(at) !== 0x02014b50 ||
      zip.readUInt16LE(at + 34) !== 0
    ) {
      invalid()
    }
    const flags = zip.readUInt16LE(at + 8)
    const method = zip.readUInt16LE(at + 10)
    const crc = zip.readUInt32LE(at + 16)
    const compressed = zip.readUInt32LE(at + 20)
    const size = zip.readUInt32LE(at + 24)
    const nameBytes = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    if (
      !nameBytes ||
      nameBytes > 512 ||
      (flags & ~0x080e) !== 0 ||
      (method !== 0 && method !== 8) ||
      (method === 0 && size !== compressed) ||
      local + 30 > directory ||
      zip.readUInt32LE(local) !== 0x04034b50
    ) {
      invalid()
    }
    const rawName = zip.subarray(at + 46, at + 46 + nameBytes)
    const name = new TextDecoder('utf-8', { fatal: true }).decode(rawName)
    const dataStart = local + 30 + nameBytes + zip.readUInt16LE(local + 28)
    advertised += size
    if (
      members.has(name) ||
      name.startsWith('/') ||
      /[:\\\p{Cc}]/u.test(name) ||
      name.split('/').includes('..') ||
      advertised > MAX_EXPANDED ||
      zip.readUInt16LE(local + 6) !== flags ||
      zip.readUInt16LE(local + 8) !== method ||
      zip.readUInt16LE(local + 26) !== nameBytes ||
      !rawName.equals(zip.subarray(local + 30, local + 30 + nameBytes)) ||
      dataStart + compressed > directory ||
      (!(flags & 8) &&
        (zip.readUInt32LE(local + 14) !== crc ||
          zip.readUInt32LE(local + 18) !== compressed ||
          zip.readUInt32LE(local + 22) !== size))
    ) {
      invalid()
    }
    members.set(name, { method, size, data: zip.subarray(dataStart, dataStart + compressed), crc })
    at += 46 + nameBytes + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  if (at !== footer) {
    invalid()
  }

  let expanded = 0
  return (name) => {
    const member = members.get(name)
    if (!member) {
      return null
    }
    expanded += member.size
    if (!member.size || member.size > MAX_PART || expanded > MAX_EXPANDED) {
      invalid()
    }
    let bytes = member.data
    if (member.method === 8) {
      bytes = Buffer.alloc(member.size)
      let used = 0
      // Streaming small compressed chunks also bounds transient inflate output for dishonest sizes.
      const stream = new Inflate((chunk) => {
        if (chunk.length > bytes.length - used) {
          invalid()
        }
        bytes.set(chunk, used)
        used += chunk.length
      })
      for (let pos = 0; pos < member.data.length; pos += 1024) {
        const end = Math.min(pos + 1024, member.data.length)
        stream.push(member.data.subarray(pos, end), end === member.data.length)
      }
      if (used !== member.size) {
        invalid()
      }
    }
    if (crc32(bytes) !== member.crc) {
      invalid()
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
}
