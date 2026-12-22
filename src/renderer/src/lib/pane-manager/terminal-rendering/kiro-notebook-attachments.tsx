import { useState, type ReactNode } from 'react'
import type { Nodes } from 'mdast'
import type {
  KiroNotebookFile,
  KiroReplyImage,
  LocalKiroGraphics
} from '../../../../../shared/agent-status/contracts/local-kiro-graphics'

type SheetFile = Extract<KiroNotebookFile, { kind: 'sheet' }>

export function KiroNotebookSheet({ file }: { file: SheetFile }): ReactNode {
  const [selected, select] = useState(0)
  const sheet = file.sheets[selected]
  if (!sheet) {
    return <span>{file.name} (no readable sheets)</span>
  }
  return (
    <section data-kiro-notebook-sheet="" aria-label={`Workbook: ${file.name}`}>
      <header>
        <strong>{file.name}</strong>
        <label>
          Sheet{' '}
          <select value={selected} onChange={(event) => select(Number(event.currentTarget.value))}>
            {file.sheets.map(({ name }, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </header>
      {sheet.rows.length ? (
        <div
          className="kiro-notebook-table-scroll"
          tabIndex={0}
          role="region"
          aria-label={sheet.name}
        >
          <table aria-label={`${sheet.name} (read only)`}>
            <tbody>
              {sheet.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((value, j) => (
                    <td key={j}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Empty sheet</p>
      )}
    </section>
  )
}

type Bound = KiroNotebookFile | KiroReplyImage

export type NotebookAttachments = {
  at(node: Nodes): Bound | undefined
  pngUrl(image: KiroReplyImage): string
  dispose(): void
}

/** This index and its blob URLs belong to one completed reply, never to its PTY or pane. */
export function indexNotebookAttachments(reply: LocalKiroGraphics): NotebookAttachments {
  const placements = new Map<number, { end: number; asset: Bound } | null>()
  const urls = new Map<KiroReplyImage, string>()
  function bind(start: number | undefined, end: number | undefined, asset: Bound): boolean {
    if (
      start === undefined ||
      end === undefined ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= end ||
      end > reply.markdown.length
    ) {
      return false
    }
    // Conflicting placements are not evidence for either attachment.
    placements.set(start, placements.has(start) ? null : { end, asset })
    return true
  }
  for (const image of reply.images) {
    if (bind(image.sourceStart, image.sourceEnd, image)) {
      for (const point of image.alsoAt ?? []) {
        bind(point.start, point.end, image)
      }
    }
  }
  for (const file of reply.files ?? []) {
    bind(file.start, file.end, file)
  }
  return {
    at(node: Nodes): Bound | undefined {
      const start = node.position?.start.offset
      const hit = start === undefined ? undefined : placements.get(start)
      return hit && hit.end === node.position?.end.offset ? hit.asset : undefined
    },
    pngUrl(image: KiroReplyImage): string {
      let url = urls.get(image)
      if (!url) {
        const { png } = image
        // IPC may supply a view over only part of the underlying buffer.
        const bytes =
          png.buffer instanceof ArrayBuffer
            ? new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
            : new Uint8Array(png)
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
        urls.set(image, url)
      }
      return url
    },
    dispose() {
      for (const url of urls.values()) {
        URL.revokeObjectURL(url)
      }
      urls.clear()
      placements.clear()
    }
  }
}

export function NotebookImage({
  image,
  url,
  alt,
  start,
  end
}: {
  image: KiroReplyImage
  url: string
  alt: string
  start: number
  end: number
}): ReactNode {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return <span>Image unavailable: {alt}</span>
  }
  // Main has verified IHDR. Reserve the intrinsic aspect ratio before the first decode
  // so a new notebook cell does not push an older reply out of view on load.
  const { png } = image
  const header = png.byteLength >= 24 ? new DataView(png.buffer, png.byteOffset, 24) : undefined
  return (
    <img
      data-kiro-notebook-image=""
      data-source-start={start}
      data-source-end={end}
      src={url}
      alt={alt}
      width={header?.getUint32(16)}
      height={header?.getUint32(20)}
      draggable={false}
      decoding="async"
      onError={() => setFailed(true)}
    />
  )
}
