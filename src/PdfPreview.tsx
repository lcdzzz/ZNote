import {
  ChevronDown, ChevronUp, ExternalLink, Eye, LayoutGrid, ListTree,
  Maximize2, Minus, Moon, Plus, RotateCw, Search, StretchHorizontal, X,
} from 'lucide-react'
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { explain, type SearchTarget } from './api'
import { openPdf, pdfPageText } from './pdfDocument'
import { useFindShortcut } from './documentFind'
import { literalMatches } from './textSearch'
import { type MediaZoom } from './viewControls'
import 'pdfjs-dist/web/pdf_viewer.css'

type FitMode = 'width' | 'page' | 'custom'
type DrawerTab = 'thumbnails' | 'outline'
type PageSize = { width: number; height: number }
type PdfMatch = { page: number; indexInPage: number }
type OutlineEntry = { title: string; page: number | null; level: number }

const minScale = 0.5
const maxScale = 3.0
const clampScale = (value: number) => Math.max(minScale, Math.min(maxScale, value))

function readSavedPage(path: string) {
  try {
    const raw = window.localStorage.getItem(`znote.pdf.page:${path}`)
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed >= 1 ? Math.trunc(parsed) : 1
  } catch { return 1 }
}

function saveLastPage(path: string, page: number) {
  try { window.localStorage.setItem(`znote.pdf.page:${path}`, String(page)) } catch { /* Best-effort. */ }
}

async function resolveOutline(pdf: PDFDocumentProxy): Promise<OutlineEntry[]> {
  const raw = await pdf.getOutline().catch(() => null)
  if (!raw?.length) return []
  const result: OutlineEntry[] = []
  async function walk(items: NonNullable<typeof raw>, level: number) {
    for (const item of items) {
      let page: number | null = null
      try {
        const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest
        if (Array.isArray(dest) && dest[0]) {
          if (typeof dest[0] === 'number') page = dest[0] + 1
          else page = (await pdf.getPageIndex(dest[0])) + 1
        }
      } catch { /* Ignore unresolvable outline destination. */ }
      result.push({ title: item.title || '未命名章节', page, level })
      if (item.items?.length) await walk(item.items, level + 1)
    }
  }
  await walk(raw, 0)
  return result
}

const PdfThumbnail = memo(function PdfThumbnail({
  pdf, pageNumber, active, rotation, scrollRoot, onSelect,
}: {
  pdf: PDFDocumentProxy
  pageNumber: number
  active: boolean
  rotation: number
  scrollRoot: HTMLDivElement | null
  onSelect: (page: number) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = buttonRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      entries => { if (entries[0]?.isIntersecting) setVisible(true) },
      { root: scrollRoot, rootMargin: '220px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    if (!visible) return
    const target = canvasRef.current
    if (!target) return
    let disposed = false
    let render: RenderTask | undefined
    void pdf.getPage(pageNumber).then(async source => {
      if (disposed) return
      const unscaled = source.getViewport({ scale: 1, rotation })
      const thumbScale = 124 / unscaled.width
      const viewport = source.getViewport({ scale: thumbScale, rotation })
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      target.width = Math.max(1, Math.floor(viewport.width * dpr))
      target.height = Math.max(1, Math.floor(viewport.height * dpr))
      target.style.width = `${viewport.width}px`
      target.style.height = `${viewport.height}px`
      render = source.render({ canvas: target, viewport, transform: [dpr, 0, 0, dpr, 0, 0] })
      await render.promise
    }).catch(() => { /* Cancelled or unmounted. */ })
    return () => {
      disposed = true
      render?.cancel()
    }
  }, [pdf, pageNumber, visible, rotation])

  useEffect(() => {
    if (active) buttonRef.current?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <button
      ref={buttonRef}
      type="button"
      className={'pdf-thumb' + (active ? ' is-active' : '')}
      onClick={() => onSelect(pageNumber)}
      aria-current={active ? 'page' : undefined}
    >
      <span className="pdf-thumb-frame">
        <canvas ref={canvasRef} />
      </span>
      <span className="pdf-thumb-num">{pageNumber}</span>
    </button>
  )
})

const PdfPageView = memo(function PdfPageView({
  pdf, pageNumber, scale, rotation, defaultSize, scrollRoot, markedQuery, activeMatchIndex, registerEl,
}: {
  pdf: PDFDocumentProxy
  pageNumber: number
  scale: number
  rotation: number
  defaultSize: PageSize
  scrollRoot: HTMLDivElement | null
  markedQuery: string
  activeMatchIndex: number | null
  registerEl: (page: number, el: HTMLDivElement | null) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(pageNumber <= 2)
  const [pageSize, setPageSize] = useState<PageSize>(defaultSize)
  const [rendered, setRendered] = useState(false)

  useEffect(() => {
    setPageSize(defaultSize)
  }, [defaultSize.width, defaultSize.height, rotation])

  useEffect(() => {
    const el = wrapRef.current
    registerEl(pageNumber, el)
    return () => registerEl(pageNumber, null)
  }, [pageNumber, registerEl])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      entries => setInView(Boolean(entries[0]?.isIntersecting)),
      { root: scrollRoot, rootMargin: '700px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    const target = canvasRef.current
    const layerHost = textRef.current
    if (!target || !layerHost) return
    if (!inView) {
      target.width = 0
      target.height = 0
      layerHost.replaceChildren()
      setRendered(false)
      return
    }
    let disposed = false
    let render: RenderTask | undefined
    let layer: TextLayer | undefined
    setRendered(false)
    layerHost.replaceChildren()

    void pdf.getPage(pageNumber).then(async source => {
      if (disposed) return
      const base = source.getViewport({ scale: 1, rotation })
      setPageSize(prev => (Math.abs(prev.width - base.width) > 1 || Math.abs(prev.height - base.height) > 1)
        ? { width: base.width, height: base.height }
        : prev)
      const viewport = source.getViewport({ scale, rotation })
      const outputScale = Math.min(window.devicePixelRatio || 1, 4096 / Math.max(viewport.width, viewport.height))
      target.width = Math.max(1, Math.floor(viewport.width * outputScale))
      target.height = Math.max(1, Math.floor(viewport.height * outputScale))
      target.style.width = `${viewport.width}px`
      target.style.height = `${viewport.height}px`
      layerHost.style.setProperty('--scale-factor', String(viewport.scale))
      layerHost.style.setProperty('--total-scale-factor', String(viewport.scale))
      render = source.render({ canvas: target, viewport, transform: [outputScale, 0, 0, outputScale, 0, 0] })
      layer = new TextLayer({ textContentSource: source.streamTextContent(), container: layerHost, viewport })
      await Promise.all([render.promise, layer.render()])
      if (!disposed) setRendered(true)
    }).catch(() => { /* Cancelled on zoom or fast scroll. */ })

    return () => {
      disposed = true
      render?.cancel()
      layer?.cancel()
    }
  }, [pdf, pageNumber, inView, scale, rotation])

  useEffect(() => {
    const host = textRef.current
    if (!host || !rendered) return
    const spans: { span: HTMLElement; from: number; to: number }[] = []
    let content = ''
    for (const node of host.querySelectorAll<HTMLElement>('span:not(.markedContent), br')) {
      node.classList.remove('pdf-find-match', 'pdf-find-current')
      if (node.tagName === 'BR') {
        if (!content.endsWith(' ')) content += ' '
      } else if (node.textContent) {
        const chunk = node.textContent.replace(/\s+/g, ' ')
        spans.push({ span: node, from: content.length, to: content.length + chunk.length })
        content += chunk
      }
    }
    const needle = markedQuery.trim().replace(/\s+/g, ' ')
    if (!needle) return
    const found = literalMatches(content, needle)
    let matchIdx = 0
    let activeSpan: HTMLElement | undefined
    for (const item of spans) {
      while (found[matchIdx] && found[matchIdx].to <= item.from) matchIdx++
      if (found[matchIdx] && found[matchIdx].from < item.to) {
        item.span.classList.add('pdf-find-match')
        if (activeMatchIndex !== null && matchIdx === activeMatchIndex) {
          item.span.classList.add('pdf-find-current')
          activeSpan ??= item.span
        }
      }
    }
    activeSpan?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [rendered, markedQuery, activeMatchIndex])

  const width = Math.round(pageSize.width * scale)
  const height = Math.round(pageSize.height * scale)

  return (
    <div
      ref={wrapRef}
      className="pdf-page"
      data-page={pageNumber}
      style={{ width, height }}
    >
      <canvas ref={canvasRef} aria-label={`PDF 第 ${pageNumber} 页`} />
      <div ref={textRef} className="textLayer" />
      <span className="pdf-page-badge" aria-hidden="true">{pageNumber}</span>
    </div>
  )
})

export default function PdfPreview({ path, bytes, target, mediaView, onQuickLook, onOpenExternal }: {
  path: string
  bytes: Uint8Array
  target?: SearchTarget
  mediaView: MediaZoom
  onQuickLook: () => void
  onOpenExternal: () => void
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [baseSize, setBaseSize] = useState<PageSize>({ width: 612, height: 792 })
  const [currentPage, setCurrentPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [editingPageInput, setEditingPageInput] = useState(false)
  const [fitMode, setFitMode] = useState<FitMode>('width')
  const [customScale, setCustomScale] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [nightPaper, setNightPaper] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('thumbnails')
  const [outline, setOutline] = useState<OutlineEntry[]>([])
  const [viewportSize, setViewportSize] = useState({ width: 820, height: 700 })
  const [error, setError] = useState('')

  // Search state
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [markedQuery, setMarkedQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [matches, setMatches] = useState<PdfMatch[]>([])
  const [matchCursor, setMatchCursor] = useState(0)

  const scrollRef = useRef<HTMLDivElement>(null)
  const drawerScrollRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pageEls = useRef(new Map<number, HTMLDivElement>())
  const pageTextCache = useRef(new Map<number, string>())
  const searchToken = useRef(0)
  const prevMediaScale = useRef(mediaView.scale)
  const restoredInitial = useRef(false)

  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(pageNumber, el)
    else pageEls.current.delete(pageNumber)
  }, [])

  // Load PDF document and page 1 dimensions + embedded outline
  useEffect(() => {
    const task = openPdf(bytes)
    let disposed = false
    setError('')
    setPdf(undefined)
    setOutline([])
    pageTextCache.current.clear()
    restoredInitial.current = false
    void task.promise.then(async doc => {
      if (disposed) return
      const first = await doc.getPage(1)
      if (disposed) return
      const vp = first.getViewport({ scale: 1, rotation: 0 })
      setBaseSize({ width: vp.width, height: vp.height })
      setPdf(doc)
      void resolveOutline(doc).then(items => { if (!disposed) setOutline(items) })
    }).catch(err => { if (!disposed) setError(explain(err)) })
    return () => {
      disposed = true
      searchToken.current++
      void task.destroy().catch(() => {})
    }
  }, [bytes])

  // Observe scroll container dimensions for Fit Width / Fit Page
  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setViewportSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  // Sync with App-level Cmd+/Cmd-/Cmd0 zoom shortcuts
  useEffect(() => {
    if (mediaView.scale === prevMediaScale.current) return
    prevMediaScale.current = mediaView.scale
    if (mediaView.scale === 1) {
      setFitMode('width')
    } else {
      setFitMode('custom')
      setCustomScale(clampScale(mediaView.scale))
    }
  }, [mediaView.scale])

  const rotatedBase = useMemo(() => {
    const swapped = rotation % 180 !== 0
    return swapped ? { width: baseSize.height, height: baseSize.width } : baseSize
  }, [baseSize, rotation])

  const effectiveScale = useMemo(() => {
    if (fitMode === 'width') {
      const usable = Math.max(240, viewportSize.width - 56)
      return clampScale(usable / rotatedBase.width)
    }
    if (fitMode === 'page') {
      const usableW = Math.max(240, viewportSize.width - 56)
      const usableH = Math.max(240, viewportSize.height - 44)
      return clampScale(Math.min(usableW / rotatedBase.width, usableH / rotatedBase.height))
    }
    return clampScale(customScale)
  }, [fitMode, customScale, viewportSize, rotatedBase])

  const zoomPercent = Math.round(effectiveScale * 100)

  const scrollToPage = useCallback((targetPage: number, smooth = true) => {
    if (!pdf) return
    const clamped = Math.max(1, Math.min(pdf.numPages, Math.trunc(targetPage)))
    setCurrentPage(clamped)
    if (!editingPageInput) setPageInput(String(clamped))
    const el = pageEls.current.get(clamped)
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' })
    }
  }, [pdf, editingPageInput])

  // Restore last read page on initial load (unless a search target overrides it)
  useEffect(() => {
    if (!pdf || restoredInitial.current) return
    restoredInitial.current = true
    if (target?.location.kind === 'pdf') return
    const saved = readSavedPage(path)
    if (saved > 1 && saved <= pdf.numPages) {
      requestAnimationFrame(() => scrollToPage(saved, false))
    }
  }, [pdf, path, target, scrollToPage])

  // Track current visible page on continuous scroll
  useEffect(() => {
    const container = scrollRef.current
    if (!container || !pdf) return
    let raf = 0
    const onScroll = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const rect = container.getBoundingClientRect()
        const anchorY = rect.top + Math.min(180, rect.height * 0.3)
        let closestPage = 1
        let minDistance = Infinity
        for (const [num, el] of pageEls.current.entries()) {
          const box = el.getBoundingClientRect()
          if (box.top <= anchorY && box.bottom >= anchorY) {
            closestPage = num
            minDistance = 0
            break
          }
          const distance = Math.min(Math.abs(box.top - anchorY), Math.abs(box.bottom - anchorY))
          if (distance < minDistance) {
            minDistance = distance
            closestPage = num
          }
        }
        setCurrentPage(prev => {
          if (prev !== closestPage) {
            saveLastPage(path, closestPage)
            if (!editingPageInput) setPageInput(String(closestPage))
          }
          return closestPage
        })
      })
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [pdf, path, editingPageInput])

  // Trackpad pinch / Cmd+Wheel smooth zoom
  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
      setFitMode('custom')
      setCustomScale(prev => clampScale((fitMode === 'custom' ? prev : effectiveScale) * factor))
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => container.removeEventListener('wheel', onWheel)
  }, [fitMode, effectiveScale])

  // Cmd+F shortcut
  useFindShortcut(() => {
    if (!pdf) return
    setSearchOpen(true)
    requestAnimationFrame(() => { searchInputRef.current?.focus(); searchInputRef.current?.select() })
  }, false)

  // Handle global library search jump target
  useEffect(() => {
    if (!pdf || target?.location.kind !== 'pdf') return
    const targetPage = target.location.page
    setSearchOpen(true)
    setQuery(target.query)
    setMarkedQuery(target.query)
    requestAnimationFrame(() => scrollToPage(targetPage, false))
  }, [pdf, target, scrollToPage])

  // Run full-document search when query is submitted or changed
  const runSearch = useCallback(async (rawQuery: string, preferPage?: number) => {
    const needle = rawQuery.trim().replace(/\s+/g, ' ')
    if (!pdf || !needle) {
      setMatches([])
      setMarkedQuery('')
      setMatchCursor(0)
      return
    }
    const token = ++searchToken.current
    setSearching(true)
    setMarkedQuery(rawQuery)
    const found: PdfMatch[] = []
    try {
      for (let num = 1; num <= pdf.numPages; num++) {
        if (searchToken.current !== token) return
        let text = pageTextCache.current.get(num)
        if (text === undefined) {
          text = await pdfPageText(pdf, num)
          pageTextCache.current.set(num, text)
        }
        if (searchToken.current !== token) return
        const pageHits = literalMatches(text, needle)
        for (let i = 0; i < pageHits.length; i++) {
          found.push({ page: num, indexInPage: i })
        }
      }
      if (searchToken.current !== token) return
      setMatches(found)
      if (found.length > 0) {
        const startPage = preferPage ?? currentPage
        const firstIdx = found.findIndex(item => item.page >= startPage)
        const nextIdx = firstIdx >= 0 ? firstIdx : 0
        setMatchCursor(nextIdx)
        scrollToPage(found[nextIdx].page, true)
      } else {
        setMatchCursor(0)
      }
    } catch {
      // Ignore cancelled search.
    } finally {
      if (searchToken.current === token) setSearching(false)
    }
  }, [pdf, currentPage, scrollToPage])

  // Debounced live search as user types
  useEffect(() => {
    if (!searchOpen) return
    const trimmed = query.trim()
    if (!trimmed) {
      searchToken.current++
      setMatches([])
      setMarkedQuery('')
      setMatchCursor(0)
      setSearching(false)
      return
    }
    const handle = window.setTimeout(() => { void runSearch(query) }, 240)
    return () => window.clearTimeout(handle)
  }, [query, searchOpen])

  function stepMatch(delta: -1 | 1) {
    if (!matches.length) return
    const next = (matchCursor + delta + matches.length) % matches.length
    setMatchCursor(next)
    scrollToPage(matches[next].page, true)
  }

  function closeSearch() {
    searchToken.current++
    setSearchOpen(false)
    setQuery('')
    setMarkedQuery('')
    setMatches([])
    setMatchCursor(0)
    setSearching(false)
    scrollRef.current?.focus({ preventScroll: true })
  }

  function stepZoomBy(delta: -1 | 1) {
    const next = clampScale(Math.round((effectiveScale + delta * 0.2) * 20) / 20)
    setFitMode('custom')
    setCustomScale(next)
  }

  function handlePageSubmit(event: FormEvent) {
    event.preventDefault()
    const num = Number(pageInput)
    setEditingPageInput(false)
    if (Number.isFinite(num)) scrollToPage(num, true)
    else setPageInput(String(currentPage))
  }

  const activeMatch = matches[matchCursor]
  const pageNumbers = useMemo(() => pdf ? Array.from({ length: pdf.numPages }, (_, i) => i + 1) : [], [pdf])
  const progress = pdf && pdf.numPages > 1 ? ((currentPage - 1) / (pdf.numPages - 1)) * 100 : 100

  return (
    <div className="pdf-workspace">
      <div className="editor-toolbar pdf-toolbar" aria-label="PDF 工具栏" data-focus-search={searchOpen}>
        <button
          type="button"
          aria-pressed={drawerOpen}
          title={drawerOpen ? '隐藏缩略图与目录' : '显示缩略图与目录'}
          onClick={() => setDrawerOpen(open => !open)}
        >
          <LayoutGrid size={15} />
          <span>目录</span>
        </button>

        <i />

        <div className="pdf-page-control">
          <button type="button" aria-label="上一页" title="上一页" disabled={!pdf || currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}>
            <ChevronUp size={15} />
          </button>
          <form onSubmit={handlePageSubmit}>
            <input
              aria-label="页码"
              inputMode="numeric"
              value={pageInput}
              disabled={!pdf}
              onFocus={event => { setEditingPageInput(true); event.currentTarget.select() }}
              onChange={event => setPageInput(event.target.value)}
              onBlur={() => {
                setEditingPageInput(false)
                const num = Number(pageInput)
                if (Number.isFinite(num) && num !== currentPage) scrollToPage(num, true)
                else setPageInput(String(currentPage))
              }}
            />
            <span className="pdf-page-total">/ {pdf?.numPages ?? '–'}</span>
          </form>
          <button type="button" aria-label="下一页" title="下一页" disabled={!pdf || currentPage >= pdf.numPages} onClick={() => scrollToPage(currentPage + 1)}>
            <ChevronDown size={15} />
          </button>
        </div>

        <i />

        <button type="button" aria-label="缩小" title="缩小 ⌘−" disabled={!pdf || effectiveScale <= minScale} onClick={() => stepZoomBy(-1)}>
          <Minus size={15} />
        </button>
        <button
          type="button"
          className="pdf-zoom-readout"
          title="点击恢复适合宽度"
          onClick={() => setFitMode('width')}
        >
          {zoomPercent}%
        </button>
        <button type="button" aria-label="放大" title="放大 ⌘+" disabled={!pdf || effectiveScale >= maxScale} onClick={() => stepZoomBy(1)}>
          <Plus size={15} />
        </button>

        <button
          type="button"
          aria-pressed={fitMode === 'width'}
          title="适合宽度（随窗口自动缩放）"
          onClick={() => setFitMode('width')}
        >
          <StretchHorizontal size={15} />
          <span>适宽</span>
        </button>
        <button
          type="button"
          aria-pressed={fitMode === 'page'}
          title="适合整页"
          onClick={() => setFitMode('page')}
        >
          <Maximize2 size={14} />
          <span>整页</span>
        </button>

        <i />

        <button type="button" title="顺时针旋转 90°" aria-label="旋转页面" onClick={() => setRotation(r => (r + 90) % 360)}>
          <RotateCw size={15} />
        </button>
        <button
          type="button"
          aria-pressed={nightPaper}
          title={nightPaper ? '关闭护眼反色' : '夜间护眼反色阅读'}
          aria-label="护眼反色"
          onClick={() => setNightPaper(v => !v)}
        >
          <Moon size={15} />
        </button>

        <div className="toolbar-space" />

        <button
          type="button"
          aria-pressed={searchOpen}
          title="查找 PDF 文字 ⌘F"
          onClick={() => {
            if (searchOpen) closeSearch()
            else {
              setSearchOpen(true)
              requestAnimationFrame(() => { searchInputRef.current?.focus(); searchInputRef.current?.select() })
            }
          }}
        >
          <Search size={15} />
          <span>查找</span>
        </button>
        <button type="button" title="使用 macOS 快速查看" onClick={onQuickLook}><Eye size={15} />快速查看</button>
        <button type="button" title="使用系统默认应用打开" onClick={onOpenExternal}><ExternalLink size={14} />外部打开</button>

        {pdf && <div className="pdf-progress-track" aria-hidden="true"><div className="pdf-progress-fill" style={{ width: `${progress}%` }} /></div>}
      </div>

      {searchOpen && (
        <div className="document-find pdf-find-overlay" onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape') { event.preventDefault(); closeSearch() }
        }}>
          <div className="find-bar">
            <Search size={15} />
            <input
              ref={searchInputRef}
              aria-label="查找 PDF 文字"
              placeholder="查找 PDF 全文…"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (matches.length) stepMatch(event.shiftKey ? -1 : 1)
                  else void runSearch(query)
                }
              }}
            />
            <span role="status">
              {searching ? '搜索中…' : matches.length ? `${matchCursor + 1} / ${matches.length} · 第 ${activeMatch?.page} 页` : query.trim() ? '无匹配' : '0 项'}
            </span>
            <button type="button" className="icon-button" aria-label="上一处" title="上一处 ⇧↵" disabled={!matches.length} onClick={() => stepMatch(-1)}>
              <ChevronUp size={15} />
            </button>
            <button type="button" className="icon-button" aria-label="下一处" title="下一处 ↵" disabled={!matches.length} onClick={() => stepMatch(1)}>
              <ChevronDown size={15} />
            </button>
            <button type="button" className="icon-button" aria-label="关闭查找" onClick={closeSearch}>
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="pdf-body">
        {drawerOpen && pdf && (
          <aside className="pdf-drawer" aria-label="PDF 导航面板">
            <div className="pdf-drawer-tabs">
              <button type="button" className={drawerTab === 'thumbnails' ? 'active' : ''} onClick={() => setDrawerTab('thumbnails')}>
                <LayoutGrid size={13} /> 缩略图
              </button>
              <button type="button" className={drawerTab === 'outline' ? 'active' : ''} onClick={() => setDrawerTab('outline')}>
                <ListTree size={13} /> 目录
              </button>
            </div>
            <div className="pdf-drawer-scroll" ref={drawerScrollRef}>
              {drawerTab === 'thumbnails' ? (
                <div className="pdf-thumb-list">
                  {pageNumbers.map(num => (
                    <PdfThumbnail
                      key={num}
                      pdf={pdf}
                      pageNumber={num}
                      active={num === currentPage}
                      rotation={rotation}
                      scrollRoot={drawerScrollRef.current}
                      onSelect={page => scrollToPage(page, true)}
                    />
                  ))}
                </div>
              ) : (
                <div className="pdf-outline-list">
                  {outline.length > 0 ? outline.map((item, idx) => (
                    <button
                      key={`${item.title}-${idx}`}
                      type="button"
                      className={'pdf-outline-item' + (item.page === currentPage ? ' is-active' : '')}
                      style={{ paddingLeft: 10 + Math.min(item.level, 4) * 12 }}
                      disabled={item.page === null}
                      onClick={() => { if (item.page !== null) scrollToPage(item.page, true) }}
                    >
                      <span>{item.title}</span>
                      {item.page !== null && <small>{item.page}</small>}
                    </button>
                  )) : <p className="side-empty">此 PDF 未包含内置书签目录，可切换到「缩略图」快速浏览。</p>}
                </div>
              )}
            </div>
          </aside>
        )}

        <div
          ref={scrollRef}
          className={'preview-scroll pdf-scroll' + (nightPaper ? ' is-night-paper' : '')}
          tabIndex={0}
          data-editor-focus
        >
          {error && <p className="center-state" role="alert">{error}</p>}
          {!pdf && !error && <p className="center-state">正在加载 PDF…</p>}
          {pdf && !error && (
            <div className="pdf-pages">
              {pageNumbers.map(num => (
                <PdfPageView
                  key={num}
                  pdf={pdf}
                  pageNumber={num}
                  scale={effectiveScale}
                  rotation={rotation}
                  defaultSize={rotatedBase}
                  scrollRoot={scrollRef.current}
                  markedQuery={markedQuery}
                  activeMatchIndex={activeMatch?.page === num ? activeMatch.indexInPage : null}
                  registerEl={registerPageEl}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
