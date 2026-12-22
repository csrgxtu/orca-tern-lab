import { useCallback, useId, useState } from 'react'
import {
  buildNotebookHtmlDocument,
  buildNotebookWebDocument,
  notebookWebTarget,
  type NotebookFrameDocument
} from './kiro-notebook-preview-document'

function NotebookPreview({
  kind,
  label,
  openDocument
}: {
  kind: 'html' | 'web'
  label: string
  openDocument: (() => NotebookFrameDocument | null) | null
}) {
  const id = useId()
  const [frame, setFrame] = useState<NotebookFrameDocument | null>(null)
  const [failed, setFailed] = useState(false)
  const unavailable = !openDocument || failed
  const title = `${kind === 'html' ? 'Static HTML snapshot' : 'Web preview'}: ${label}`
  // React can coerce a lower-case boolean prop to false. Set the DOM attribute
  // before assigning srcdoc, so the initial navigation is already isolated.
  const attach = useCallback(
    (element: HTMLIFrameElement | null) => {
      if (!element || !frame) {
        return
      }
      if (kind === 'web') {
        element.setAttribute('credentialless', '')
        if (!('credentialless' in element) || element.credentialless !== true) {
          setFailed(true)
          return
        }
      }
      element.srcdoc = frame.srcDoc
    },
    [frame, kind]
  )
  return (
    <div
      className="kiro-notebook-preview"
      data-kind={kind}
      data-state={unavailable ? 'unavailable' : frame ? 'open' : 'closed'}
    >
      <span className="kiro-notebook-preview-label">{kind === 'html' ? title : label}</span>{' '}
      {unavailable ? (
        <span className="kiro-notebook-preview-reason">
          {kind === 'web'
            ? 'Web preview unavailable for this address or browser.'
            : 'No safe HTML snapshot available.'}
        </span>
      ) : (
        <button
          type="button"
          className="kiro-notebook-preview-toggle"
          aria-label={`${frame ? 'Close' : 'Open'} ${title}`}
          aria-expanded={Boolean(frame)}
          aria-controls={frame ? id : undefined}
          onClick={() => {
            if (frame) {
              setFrame(null)
              return
            }
            // A stricter renderer may refuse the inert template sink (Trusted Types).
            // Do not fall back to raw srcdoc, a file URL, or an external browser.
            try {
              const next = openDocument()
              if (next) {
                setFrame(next)
              } else {
                setFailed(true)
              }
            } catch {
              setFailed(true)
            }
          }}
        >
          {frame ? 'Close preview' : 'Open preview'}
        </button>
      )}
      {!unavailable && frame && (
        <iframe
          id={id}
          title={title}
          className="kiro-notebook-preview-frame"
          sandbox={frame.sandbox}
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; payment 'none'; usb 'none'; serial 'none'; display-capture 'none'"
          ref={attach}
        />
      )}
    </div>
  )
}

/** The caller must first bind the URL to the authorized source position and explicit request. */
export function KiroNotebookWebPreview({ url }: { url: string }) {
  return (
    <NotebookPreview
      key={url}
      kind="web"
      label={url}
      openDocument={notebookWebTarget(url) ? () => buildNotebookWebDocument(url) : null}
    />
  )
}

/** Accept an authorized snapshot, never a local path. A replacement needs its own activation. */
export function KiroNotebookHtmlPreview({ html, name }: { html: string; name: string }) {
  return (
    <NotebookPreview
      key={`${name.length}:${name}${html}`}
      kind="html"
      label={name}
      openDocument={() => buildNotebookHtmlDocument(html)}
    />
  )
}
