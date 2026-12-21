// Development only: pin both files to the official 1.0.1 build manifest.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const version = '1.0.1'
const artifacts = [
  [
    'stencil_tern_web.js',
    127624,
    'd66c700ea7e60bedb260c6a8f165e60bd50db1c471c972f1da21c017368db8cc'
  ],
  [
    'stencil_tern_web_bg.wasm',
    119889332,
    '8af523f995d8130a0e4c1c74e9ba6e36f8f59edfa33475060598193d7ed4b399'
  ]
]
const dir = resolve(import.meta.dirname, '../../../..', '.cache/tern-lab', version)
async function verify(file, size, sha) {
  const hash = createHash('sha256')
  let length = 0
  for await (const chunk of createReadStream(file)) {
    length += chunk.length
    if (length > size) {
      return false
    }
    hash.update(chunk)
  }
  return length === size && hash.digest('hex') === sha
}
await mkdir(dir, { recursive: true })
for (const [name, size, sha] of artifacts) {
  const target = join(dir, name)
  if (
    !(await verify(target, size, sha).catch((err) => {
      if (err.code === 'ENOENT') {
        return false
      }
      throw err
    }))
  ) {
    const url = `https://build.stencil.so/web/tern/${version}/${name}`
    const tmp = `${target}.${randomUUID()}.tmp`
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
      if (!response.ok || !response.body) {
        throw new Error(`${name}: HTTP ${response.status}`)
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(tmp, { flags: 'wx' }))
      if (!(await verify(tmp, size, sha))) {
        throw new Error(`${name}: integrity mismatch`)
      }
      await rename(tmp, target)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  console.log(`${name}: verified ${size} bytes`)
}
