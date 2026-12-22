import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadKiroReplyImages } from './kiro-reply-images'

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOUkAAAAASUVORK5CYII=',
  'base64'
)
let root: string
let workspace: string
let dir: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kiro-images-'))
  workspace = join(root, 'work')
  dir = join(workspace, 'charts')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'qps 1.png'), pixel)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('Kiro PNG replies', () => {
  it('loads linked and reference-style PNGs from a nested working directory in order, without treating code or alt-only text as a file', async () => {
    const markdown =
      '![direct](qps%201.png)\n\n![copy][id]\n\n[id]: <../qps.png>\n\n`![code](qps%201.png)`\n\n[image: label]'
    await writeFile(join(workspace, 'qps.png'), pixel)
    const r = await loadKiroReplyImages(markdown, workspace, dir)
    expect(r.map(({ alt, png }) => [alt, Buffer.from(png).equals(pixel)])).toEqual([
      ['direct', true],
      ['copy', true]
    ])
    expect(
      await loadKiroReplyImages(
        '```md\n![example](qps%201.png)\n```\n\n> ![quoted](qps%201.png)',
        workspace,
        dir
      )
    ).toEqual([])
  })
  it('maps repeat references by UTF-16 source range, including when another image with the same alt is missing', async () => {
    const src =
      '中文🍎 Before ![图](missing.png) → ![图](qps%201.png) → ![第二次][chart].\n\n[chart]: <qps 1.png>'
    const [direct, ref] = await loadKiroReplyImages(src, workspace, dir)
    expect(src.slice(direct.sourceStart, direct.sourceEnd)).toBe('![图](qps%201.png)')
    expect(src.slice(ref.sourceStart, ref.sourceEnd)).toBe('![第二次][chart]')
    const twice = '![a](qps%201.png) then ![b](qps%201.png)'
    const [one] = await loadKiroReplyImages(twice, workspace, dir)
    expect(one.alsoAt?.map((r) => twice.slice(r.start, r.end))).toEqual(['![b](qps%201.png)'])
  })

  it('rejects files outside the workspace including links and URLs even if the bytes are valid', async () => {
    const outside = join(root, 'secret.png')
    await writeFile(outside, pixel)
    await symlink(outside, join(workspace, 'alias.png'))
    const m = `![a](${outside}) ![b](alias.png) ![c](https://example.com/x.png) ![d](../secret.png)`
    expect(await loadKiroReplyImages(m, workspace, workspace)).toEqual([])
    expect(await loadKiroReplyImages('![wrongdir](secret.png)', workspace, root)).toEqual([])
  })
  it('rejects non-PNGs and excessive dimensions; refuses to infer paths from screen placeholders', async () => {
    const big = Buffer.from(pixel)
    big.writeUInt32BE(32000, 16)
    await writeFile(join(dir, 'large.png'), big)
    await writeFile(join(dir, 'pseudo.png'), 'not a png')
    expect(
      await loadKiroReplyImages(
        '![1](large.png) ![2](pseudo.png) [image: qps 1.png]',
        workspace,
        dir
      )
    ).toEqual([])
  })
})
