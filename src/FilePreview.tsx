import { ExternalLink, Eye } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { api, documentKind, nameOf, type SearchTarget } from './api'
import { MediaZoomButtons, type MediaZoom, type TextWrap } from './viewControls'

const PdfPreview = lazy(() => import('./PdfPreview'))
const OfficePreview = lazy(() => import('./OfficePreview'))

function ImagePreview({ path, bytes, mediaView }: { path: string; bytes: Uint8Array; mediaView: MediaZoom }) {
  const [url, setUrl] = useState('')
  const zoom = mediaView.scale
  const [failed, setFailed] = useState(false)
  const [naturalWidth, setNaturalWidth] = useState(0)
  const [availableWidth, setAvailableWidth] = useState(0)
  const viewport = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = viewport.current
    if (!container) return
    const resize = new ResizeObserver(([entry]) => setAvailableWidth(entry.contentRect.width))
    resize.observe(container)
    return () => resize.disconnect()
  }, [])
  useEffect(() => {
    const extension = path.split('.').at(-1)?.toLowerCase()
    const type = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`
    const next = URL.createObjectURL(new Blob([bytes.slice()], { type }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [bytes, path])
  return <>
    <div className="editor-toolbar" aria-label="图片工具栏">
      <MediaZoomButtons kind="image" {...mediaView} />
    </div>
    <div className="preview-scroll" ref={viewport} tabIndex={0} data-editor-focus>
      {failed ? <p role="alert">无法读取此图片。</p> : url &&
        <img src={url} alt={nameOf(path)} onError={() => setFailed(true)}
          onLoad={event => setNaturalWidth(event.currentTarget.naturalWidth)}
          style={naturalWidth && availableWidth
            ? { width: Math.min(naturalWidth, availableWidth) * zoom }
            : { maxWidth: '100%' }} />}
    </div>
  </>
}

export default function FilePreview({ path, bytes, onError, target, mediaView, textWrap }: {
  mediaView: MediaZoom
  textWrap: TextWrap
  target?: SearchTarget
  path: string
  bytes: Uint8Array
  onError: (error: unknown) => void
}) {
  const kind = documentKind(path)
  const quickLook = () => void api.quickLook(path).catch(onError)
  const openExternal = () => void api.openSystemEntry(path, false).catch(onError)

  return <section className="editor-pane">
    {kind !== 'pdf' && <div className="editor-toolbar" aria-label="文件操作">
      {kind === 'office' && <button onClick={quickLook}><Eye size={15} />快速查看</button>}
      <button onClick={openExternal}><ExternalLink size={14} />使用系统默认应用打开</button>
    </div>}
    {kind === 'image' && <ImagePreview path={path} bytes={bytes} mediaView={mediaView} />}
    {kind === 'pdf' && (
      <Suspense fallback={<div className="center-state">正在加载 PDF…</div>}>
        <PdfPreview
          path={path}
          bytes={bytes}
          target={target}
          mediaView={mediaView}
          onQuickLook={quickLook}
          onOpenExternal={openExternal}
        />
      </Suspense>
    )}
    {kind === 'office' && <Suspense fallback={<div className="center-state">正在加载正文…</div>}><OfficePreview path={path} target={target} textWrap={textWrap} /></Suspense>}
    {kind === 'file' && <div className="center-state"><p>使用系统应用查看此文件。</p></div>}
  </section>
}
