import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import type { Link, LinkReference, Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { KiroNotebookFile } from '../../shared/agent-status/contracts/local-kiro-graphics'
import { isDescendantOrEqualExact as within } from '../filesystem/local-file-io/filesystem-path-containment'
import { HTML_LIMIT, snapshotKiroHtml } from './kiro-notebook-html'
import { snapshotKiroWorkbook } from './kiro-notebook-workbook'
import { WORKBOOK_LIMIT } from './kiro-notebook-zip'
import { readKiroWorkspaceFile } from './kiro-workspace-file'

const parser = unified().use(remarkParse).freeze()

function fileLinks(markdown: string) {
  const pending: (Link | LinkReference)[] = []
  const defs = new Map<string, string>()
  const walk = (node: Nodes): void => {
    if (node.type === 'definition') {
      if (!defs.has(node.identifier)) {
        defs.set(node.identifier, node.url)
      }
    } else if (node.type === 'link' || node.type === 'linkReference') {
      pending.push(node)
    } else if (node.type !== 'blockquote' && 'children' in node) {
      for (const child of node.children) {
        walk(child)
      }
    }
  }
  walk(parser.parse(markdown))
  const links: { start: number; end: number; pathname: string; kind: 'html' | 'sheet' }[] = []
  for (const node of pending) {
    const url = node.type === 'link' ? node.url : defs.get(node.identifier)
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (!url || url.length > 4096 || start === undefined || end === undefined) {
      continue
    }
    try {
      const pathname = decodeURIComponent(url)
      if (
        /[:\\?#\p{Cc}\p{Cf}]/u.test(pathname) ||
        pathname.startsWith('//') ||
        pathname.endsWith('/')
      ) {
        continue
      }
      // Normalising a/../b can change its meaning if a is a symlink. Only leading ascents are supported.
      if (
        pathname
          .replace(/^(?:\.{1,2}\/)+/, '')
          .split('/')
          .includes('..')
      ) {
        continue
      }
      const ext = extname(pathname).toLowerCase()
      if (ext !== '.html' && ext !== '.htm' && ext !== '.xlsx') {
        continue
      }
      links.push({ start, end, pathname, kind: ext === '.xlsx' ? 'sheet' : 'html' })
      if (links.length === 12) {
        break
      }
    } catch {
      // A malformed URL cannot identify a local file.
    }
  }
  return links
}

export async function loadKiroNotebookFiles(
  markdown: string,
  workspaceRoot: string,
  cwd: string
): Promise<KiroNotebookFile[]> {
  if (
    process.platform === 'win32' ||
    !isAbsolute(workspaceRoot) ||
    !isAbsolute(cwd) ||
    markdown.length > 32768 ||
    !markdown.includes('[')
  ) {
    return []
  }
  try {
    const links = fileLinks(markdown)
    if (!links.length) {
      return []
    }
    const initial = await lstat(workspaceRoot, { bigint: true })
    if (!initial.isDirectory() || !initial.ino) {
      return []
    }
    const [root, dir] = await Promise.all([realpath(workspaceRoot), realpath(cwd)])
    if (
      !within(dir, root) ||
      (dir !== cwd && dir !== resolve(root, relative(workspaceRoot, cwd)))
    ) {
      return []
    }
    const files: KiroNotebookFile[] = []
    const cache = new Map<string, KiroNotebookFile | null>()
    for (const { start, end, pathname, kind } of links) {
      let snapshot = cache.get(pathname)
      if (snapshot === undefined) {
        snapshot = null
        const name = basename(pathname)
        const localPath =
          isAbsolute(pathname) && within(pathname, workspaceRoot)
            ? resolve(root, relative(workspaceRoot, pathname))
            : pathname
        try {
          if (kind === 'html') {
            const bytes = await readKiroWorkspaceFile(localPath, root, dir, HTML_LIMIT)
            const html = bytes && snapshotKiroHtml(bytes)
            if (html) {
              snapshot = { kind, start, end, name, html }
            }
          } else {
            const bytes = await readKiroWorkspaceFile(localPath, root, dir, WORKBOOK_LIMIT)
            if (bytes) {
              const sheets = await snapshotKiroWorkbook(bytes)
              if (sheets.length) {
                snapshot = { kind, start, end, name, sheets }
              }
            }
          }
        } catch {
          // A missing, changing, malformed, or oversized file remains an ordinary Markdown link.
        }
        cache.set(pathname, snapshot)
      }
      if (snapshot) {
        files.push({ ...snapshot, start, end })
      }
      if (files.length === 4) {
        break
      }
    }
    const final = await lstat(workspaceRoot, { bigint: true })
    return initial.dev === final.dev &&
      initial.ino === final.ino &&
      initial.ctimeNs === final.ctimeNs &&
      (await realpath(workspaceRoot)) === root
      ? files
      : []
  } catch {
    return []
  }
}
