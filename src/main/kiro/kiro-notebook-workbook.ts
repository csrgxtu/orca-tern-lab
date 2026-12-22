import { DOMParser } from '@xmldom/xmldom'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { KiroNotebookFile } from '../../shared/agent-status/contracts/local-kiro-graphics'
import { openKiroWorkbookZip } from './kiro-notebook-zip'

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const BOOK = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
type Sheets = Extract<KiroNotebookFile, { kind: 'sheet' }>['sheets']

function readXml(source: string | null, localName: string, namespace: string): Element {
  const invalid = (): never => {
    throw new Error('Unsupported workbook XML')
  }
  if (!source) {
    throw new Error('Missing workbook part')
  }
  // Limit DOM construction independently of ZIP sizes. The preview subset needs no DTD,
  // entity declarations, CDATA, comments, or processing instructions other than an XML header.
  const xml = source.replace(/^\s*<\?xml\s+[^<>?]{1,200}\?>/, '')
  if (xml.includes('<!') || xml.includes('<?') || xml.includes('\0')) {
    invalid()
  }
  const stack: string[] = []
  const names = new Set<string>()
  let count = 0
  let roots = 0
  let previous = 0
  for (let pos = xml.indexOf('<'); pos !== -1; pos = xml.indexOf('<', previous)) {
    const end = xml.indexOf('>', pos + 1)
    if (
      end === -1 ||
      end - pos > 8192 ||
      ++count > 24_000 ||
      (stack.length === 0 && xml.slice(previous, pos).trim())
    ) {
      invalid()
    }
    const tag = xml.slice(pos + 1, end)
    const match = /^\/?([A-Za-z_][\w.:-]{0,127})(?=[\s/]|$)/.exec(tag)
    if (!match || tag.includes('<')) {
      throw new Error('Invalid workbook tag')
    }
    const name = match[1]!
    if (tag.startsWith('/')) {
      if (stack.pop() !== name) {
        invalid()
      }
    } else {
      if (!stack.length && ++roots !== 1) {
        invalid()
      }
      names.add(name)
      if (!tag.endsWith('/')) {
        stack.push(name)
      }
      if (stack.length > 48 || names.size > 256) {
        invalid()
      }
    }
    previous = end + 1
  }
  if (stack.length || roots !== 1 || xml.slice(previous).trim()) {
    invalid()
  }
  const doc = new DOMParser({ errorHandler: invalid }).parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  if (!root || root.localName !== localName || root.namespaceURI !== namespace) {
    invalid()
  }
  return root
}

function* children(parent: Element | undefined, name: string): Generator<Element> {
  for (let node = parent?.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) {
      continue
    }
    const el = node as Element
    if (el.localName === name && el.namespaceURI === parent?.namespaceURI) {
      yield el
    }
  }
}

function first(parent: Element | undefined, name: string): Element | undefined {
  return children(parent, name).next().value
}

function plain(text: string, max = 256): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/, '')
}

function richText(parent: Element | undefined): string {
  let value = first(parent, 't')?.textContent ?? ''
  for (const run of children(parent, 'r')) {
    if (value.length >= 256) {
      break
    }
    value += first(run, 't')?.textContent ?? ''
  }
  return plain(value)
}

function sheetRows(sheet: Element, shared: string[]): string[][] {
  const rows: string[][] = []
  let nextRow = 1
  for (const row of children(first(sheet, 'sheetData'), 'row')) {
    const n = row.hasAttribute('r') ? Number(row.getAttribute('r')) : nextRow
    if (!Number.isInteger(n) || n < 1 || n > 40) {
      continue
    }
    nextRow = n + 1
    if (/^(?:1|true)$/.test(row.getAttribute('hidden') ?? '')) {
      continue
    }
    let col = 0
    for (const cell of children(row, 'c')) {
      const ref = cell.getAttribute('r')
      if (ref) {
        const coord = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
        if (!coord || Number(coord[2]) !== n) {
          continue
        }
        col = coord[1]!.length === 1 ? coord[1]!.charCodeAt(0) - 65 : 16
      }
      const at = col++
      if (at >= 16) {
        continue
      }
      const raw = first(cell, 'v')?.textContent ?? ''
      const type = cell.getAttribute('t')
      let value: string
      if (type === 'inlineStr') {
        value = first(cell, 'f') ? '' : richText(first(cell, 'is'))
      } else if (type === 's') {
        value = /^\d{1,7}$/.test(raw) ? (shared[Number(raw)] ?? '') : ''
      } else if (type === 'b') {
        value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : ''
      } else {
        // The displayed value is the literal or cached <v>, never a formula or external target.
        value = plain(raw)
      }
      while (rows.length < n) {
        rows.push([])
      }
      const cells = rows[n - 1]!
      while (cells.length <= at) {
        cells.push('')
      }
      cells[at] = value
    }
  }
  return rows
}

export async function snapshotKiroWorkbook(zip: Buffer): Promise<Sheets> {
  const read = openKiroWorkbookZip(zip)
  const types = readXml(read('[Content_Types].xml'), 'Types', TYPES)
  if (
    ![...children(types, 'Override')].some(
      (el) =>
        el.getAttribute('PartName') === '/xl/workbook.xml' &&
        el.getAttribute('ContentType') === BOOK
    )
  ) {
    return []
  }
  const packageRels = readXml(read('_rels/.rels'), 'Relationships', RELS)
  if (
    ![...children(packageRels, 'Relationship')].some(
      (el) =>
        (!el.hasAttribute('TargetMode') || el.getAttribute('TargetMode') === 'Internal') &&
        el.getAttribute('Type') === `${OFFICE}/officeDocument` &&
        /^\/?xl\/workbook\.xml$/.test(el.getAttribute('Target') ?? '')
    )
  ) {
    return []
  }
  await yieldToHost()
  const workbook = readXml(read('xl/workbook.xml'), 'workbook', MAIN)
  const relations = readXml(read('xl/_rels/workbook.xml.rels'), 'Relationships', RELS)
  const targets = new Map<string, string>()
  let shared: string[] | undefined
  for (const rel of children(relations, 'Relationship')) {
    if (rel.hasAttribute('TargetMode') && rel.getAttribute('TargetMode') !== 'Internal') {
      continue
    }
    const target = (rel.getAttribute('Target') ?? '').replace(/^\/xl\//, '')
    const id = rel.getAttribute('Id')
    if (!id) {
      continue
    }
    if (
      rel.getAttribute('Type') === `${OFFICE}/worksheet` &&
      /^worksheets\/[\w.-]+\.xml$/.test(target)
    ) {
      if (targets.has(id)) {
        throw new Error('Duplicate sheet relationship')
      }
      targets.set(id, `xl/${target}`)
    } else if (
      rel.getAttribute('Type') === `${OFFICE}/sharedStrings` &&
      target === 'sharedStrings.xml'
    ) {
      if (shared) {
        throw new Error('Duplicate shared strings relationship')
      }
      await yieldToHost()
      const strings = readXml(read(`xl/${target}`), 'sst', MAIN)
      shared = Array.from(children(strings, 'si'), richText)
    }
  }
  const result: Sheets = []
  for (const sheet of children(first(workbook, 'sheets'), 'sheet')) {
    if (sheet.hasAttribute('state') && sheet.getAttribute('state') !== 'visible') {
      continue
    }
    const target = targets.get(sheet.getAttributeNS(OFFICE, 'id') ?? '')
    if (!target) {
      continue
    }
    await yieldToHost()
    const document = readXml(read(target), 'worksheet', MAIN)
    result.push({
      name: plain(sheet.getAttribute('name') ?? '', 31),
      rows: sheetRows(document, shared ?? [])
    })
    if (result.length === 4) {
      break
    }
  }
  return result
}
