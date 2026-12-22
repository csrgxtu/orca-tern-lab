import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadKiroNotebookFiles } from './kiro-notebook-files'
import { HTML_LIMIT } from './kiro-notebook-html'
import { openKiroWorkbookZip } from './kiro-notebook-zip'

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
const firstSheet =
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><f>SUM(5,7)</f><v>12</v></c><c r="D1"><f>3+4</f></c></row>'
const secondSheet =
  '<row r="2"><c r="B2" t="inlineStr"><is><t>May &amp; June</t></is></c><c r="C2" t="b"><v>1</v></c></row>'

function workbook(
  sheets = [firstSheet, secondSheet],
  overrides: Record<string, string> = {}
): Uint8Array {
  const entries: Record<string, string> = {}
  const sheetPath = (i: number) => `worksheets/page${i + 7}.xml`
  entries['[Content_Types].xml'] =
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${mime}.sharedStrings+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/${sheetPath(i)}" ContentType="${mime}.worksheet+xml"/>`).join('')}</Types>`
  entries['_rels/.rels'] =
    `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  entries['xl/workbook.xml'] =
    `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${sheets.map((_, i) => `<sheet name="${['Résumé', 'Monthly'][i] ?? `Page ${i + 1}`}" sheetId="${i + 1}" r:id="R${i}"/>`).join('')}</sheets></workbook>`
  entries['xl/_rels/workbook.xml.rels'] =
    `<Relationships xmlns="${pkg}"><Relationship Id="S" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>${sheets.map((_, i) => `<Relationship Id="R${i}" Type="${rel}/worksheet" Target="${sheetPath(i)}"/>`).join('')}</Relationships>`
  entries['xl/sharedStrings.xml'] =
    `<sst xmlns="${main}" count="1" uniqueCount="1"><si><r><t>Q1</t></r><r><t xml:space="preserve"> sales</t></r></si></sst>`
  sheets.forEach((rows, i) => {
    entries[`xl/${sheetPath(i)}`] =
      `<worksheet xmlns="${main}"><sheetData>${rows}</sheetData></worksheet>`
  })
  return zipSync(
    Object.fromEntries(
      Object.entries({ ...entries, ...overrides }).map(([key, xml]) => [key, Buffer.from(xml)])
    )
  )
}

let temp: string
let root: string
let cwd: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'kiro-notebook-'))
  root = join(temp, 'workspace')
  cwd = join(root, 'output')
  await mkdir(cwd, { recursive: true })
})
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('local Kiro notebook attachments', () => {
  it('snapshots real direct and reference-style links at UTF-16 offsets, not examples or plain filenames', async () => {
    await writeFile(
      join(cwd, 'report 1.HTM'),
      '<h1>收入 &amp; expense</h1><script>ignored()</script><a href="https://example.invalid/">total</a><img src="unread.png">'
    )
    const direct = '[view](report%201.HTM)'
    const reference = '[again][r]'
    const markdown = `📊 report 1.HTM\n\n\`${direct}\`\n\n> ${direct}\n\n${direct}\n\n${reference}\n\n[r]: <report 1.HTM>`
    const files = await loadKiroNotebookFiles(markdown, root, cwd)
    expect(files).toEqual(
      [direct, reference].map((src) => ({
        start: markdown.lastIndexOf(src),
        end: markdown.lastIndexOf(src) + src.length,
        kind: 'html',
        name: 'report 1.HTM',
        html: '<h1>收入 &amp; expense</h1>total'
      }))
    )
  })

  it('preserves native disclosures but disables buttons and drops their source attributes', async () => {
    await writeFile(
      join(cwd, 'controls.html'),
      '<details open><summary>Show</summary><button data-action="increment" onclick="update()">Count</button></details>'
    )
    expect(await loadKiroNotebookFiles('[page](controls.html)', root, cwd)).toMatchObject([
      {
        kind: 'html',
        html: '<details open><summary>Show</summary><button disabled>Count</button></details>'
      }
    ])
  })

  it('reads a two-sheet OOXML workbook in declared order with sparse, plain, cached values', async () => {
    await writeFile(join(root, 'budget.xlsx'), workbook())
    const md = '📊 [budget](../budget.xlsx)'
    expect(await loadKiroNotebookFiles(md, root, cwd)).toEqual([
      {
        start: md.indexOf('['),
        end: md.length,
        kind: 'sheet',
        name: 'budget.xlsx',
        sheets: [
          { name: 'Résumé', rows: [['Q1 sales', '', '12', '']] },
          { name: 'Monthly', rows: [[], ['', 'May & June', 'TRUE']] }
        ]
      }
    ])
    expect(
      await loadKiroNotebookFiles(`[absolute](<${join(root, 'budget.xlsx')}>)`, root, cwd)
    ).toMatchObject([{ kind: 'sheet', name: 'budget.xlsx' }])
  })

  it('limits workbook sheets, A1:P40 viewport, cell lengths and attachment count', async () => {
    const boundary = `<row r="40"><c r="P40" t="inlineStr"><is><t>${'A'.repeat(1000)}</t></is></c><c r="Q40"><v>17</v></c></row><row r="41"><c r="A41"><v>41</v></c></row>`
    await writeFile(join(cwd, 'wide.xlsx'), workbook([boundary, '', '', '', '']))
    const files = await loadKiroNotebookFiles(
      Array(5).fill('[one](wide.xlsx)').join(' '),
      root,
      cwd
    )
    expect(files).toHaveLength(4)
    const file = files[0]
    if (file?.kind !== 'sheet') {
      throw new Error('Expected workbook')
    }
    expect(file.sheets).toHaveLength(4)
    expect(file.sheets[0]?.rows).toHaveLength(40)
    expect(file.sheets[0]?.rows[39]).toEqual([...Array(15).fill(''), 'A'.repeat(256)])
  })

  it('rejects outside paths, linked paths, secrets and URL destinations', async () => {
    const outside = join(temp, 'outside.html')
    await writeFile(outside, '<p>private</p>')
    await symlink(temp, join(cwd, 'alias-dir'))
    await symlink(outside, join(cwd, 'alias.html'))
    await link(outside, join(cwd, 'hard.html'))
    await mkdir(join(cwd, '.hidden'))
    await writeFile(join(cwd, '.hidden', 'page.html'), '<p>hidden</p>')
    await writeFile(join(cwd, 'credentials.html'), '<p>sensitive</p>')
    const paths = [
      outside,
      '../../outside.html',
      'alias.html',
      'alias-dir/outside.html',
      'hard.html',
      'credentials.html',
      '.hidden/page.html',
      'https://example.invalid/a.xlsx',
      'file:///tmp/a.html',
      '//host/a.html'
    ]
    expect(
      await loadKiroNotebookFiles(paths.map((p) => `[link](${p})`).join(' '), root, cwd)
    ).toEqual([])
    expect(await loadKiroNotebookFiles('[page](outside.html)', root, temp)).toEqual([])
  })

  it('downgrades invalid UTF-8, oversize files/parts, corrupt ZIP and unsupported XML without suppressing the valid sibling', async () => {
    await writeFile(join(cwd, 'binary.html'), Buffer.from([60, 112, 62, 255]))
    await writeFile(join(cwd, 'large.html'), Buffer.alloc(HTML_LIMIT + 1, 'x'))
    await writeFile(join(cwd, 'bad.xlsx'), 'not a workbook')
    await writeFile(
      join(cwd, 'large.xlsx'),
      workbook([`<row><c t="inlineStr"><is><t>${'a'.repeat(1024 * 1024)}</t></is></c></row>`])
    )
    await writeFile(
      join(cwd, 'doctype.xlsx'),
      workbook(undefined, { 'xl/workbook.xml': `<!DOCTYPE workbook><workbook xmlns="${main}"/>` })
    )
    await writeFile(
      join(cwd, 'remote.xlsx'),
      workbook(undefined, {
        'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}"><Relationship Id="R0" Type="${rel}/worksheet" TargetMode="External" Target="https://example.invalid/sheet.xml"/></Relationships>`
      })
    )
    await writeFile(join(cwd, 'safe.html'), '<p>OK</p>')
    const md = [
      'binary.html',
      'large.html',
      'bad.xlsx',
      'large.xlsx',
      'doctype.xlsx',
      'remote.xlsx',
      'safe.html'
    ]
      .map((p) => `[attachment](${p})`)
      .join(' ')
    expect((await loadKiroNotebookFiles(md, root, cwd)).map((file) => file.name)).toEqual([
      'safe.html'
    ])
  })
})

it('checks actual inflated byte count even when both ZIP headers agree on the wrong size', () => {
  const bytes = Buffer.from(zipSync({ 'part.xml': Buffer.from('<part>sample</part>') }))
  const central = bytes.readUInt32LE(bytes.length - 22 + 16)
  bytes.writeUInt32LE(6, 22)
  bytes.writeUInt32LE(6, central + 24)
  expect(() => openKiroWorkbookZip(bytes)('part.xml')).toThrow()
})
