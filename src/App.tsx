import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, BookOpen, ChevronDown, ChevronRight, CircleCheck, Clock, Columns2, Crosshair,
  FileCode2, FilePlus2, FileSpreadsheet, FileText, FolderMinus, FolderOpen, FolderPlus, Folders,
  History, Keyboard, ListTree, Maximize2, Minimize2, MoreHorizontal, Palette, PanelLeft, Pencil, Plus,
  RefreshCw, Search, Sparkles, Star, Terminal, Trash2, WrapText, X,
} from 'lucide-react'
import {
  api, desktop, developerFormats, displayName, documentKind, DocumentSession, explain, nameOf, parentOf,
  type Entry, type HistoryItem, type NewEntryKind, type NewFileFormat, type SearchHit, type SearchTarget, type TrashItem,
} from './api'
import { Dialog, KindIcon } from './ui'
import { nextListIndex } from './listNavigation'
import { searchLibrary } from './librarySearch'
import { literalMatches } from './textSearch'
import ThemePicker from './ThemePicker'
import {
  WorkspaceBadge, WorkspacePopover, WorkspaceTrigger, loadPinnedWorkspaces, savePinnedWorkspaces,
} from './WorkspaceSwitcher'
import { SeasonAmbient, SeasonIcon } from './SeasonDecor'
import CommandPalette, { type PaletteCommand } from './CommandPalette'
import ShortcutsDialog from './ShortcutsDialog'
import { isDarkTheme, readSeason, readTheme, resolveSeason, saveSeason, saveTheme, seasonMeta, seasons, themes } from './themes'
import { mediaZoomLimits, readTextWrap, readTextZoom, saveViewPreferences, stepZoom, textZoomLimits, zoomKey, type ZoomStep } from './viewControls'
import {
  formatRelativeTime, loadWorkspaceState, pruneMissingPaths, recordOpenTab, recordRecentFile,
  remapPath, saveWorkspaceState, togglePinnedFile, type RecentFile,
} from './workspaceState'

const NoteEditor = lazy(() => import('./NoteEditor'))
const SheetEditor = lazy(() => import('./SheetEditor'))
const TextEditor = lazy(() => import('./TextEditor'))
const FilePreview = lazy(() => import('./FilePreview'))
type SaveStatus = 'saved' | 'waiting' | 'saving' | 'error'
type Heading = { id: string; level: number; text: string }
type ToastItem = { id: number; message: string; actionLabel?: string; onAction?: () => void }
type Modal =
  | { type: 'create'; kind: NewEntryKind }
  | { type: 'rename' | 'trash'; entry: Entry }
  | { type: 'quick'; initialQuery?: string }
  | { type: 'recycle' | 'history' | 'reload' | 'theme' | 'libraries' | 'shortcuts' }
  | { type: 'delete-trash'; item: TrashItem | null }

const emptyHits: SearchHit[] = []
const names: Record<NewEntryKind, string> = { note: '笔记', sheet: '表格', folder: '文件夹' }
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const sidebarWidthKey = 'znote.sidebarWidth'
const minSidebarWidth = 190
const maxSidebarWidth = 600
const clampSidebarWidth = (width: number) => Math.min(maxSidebarWidth, Math.max(minSidebarWidth, width))
function readSidebarWidth() {
  try {
    const stored = window.localStorage.getItem(sidebarWidthKey)
    const width = Number(stored)
    return stored && Number.isFinite(width) ? clampSidebarWidth(width) : 264
  } catch { return 264 }
}
const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder + '/')
const allDocuments = (entries: Entry[]): Entry[] =>
  entries.flatMap(entry => entry.kind === 'folder' ? allDocuments(entry.children) : [entry])

const quickFormats: { format: NewFileFormat; label: string; desc: string; kind: 'note' | 'sheet' | 'text' }[] = [
  { format: 'txt', label: '纯文本', desc: '.txt 默认', kind: 'text' },
  { format: 'md', label: 'Markdown', desc: '.md 笔记', kind: 'note' },
  { format: 'xlsx', label: 'Excel 表格', desc: '.xlsx 推荐', kind: 'sheet' },
  { format: 'csv', label: 'CSV 数据', desc: '.csv 表格', kind: 'sheet' },
  { format: 'json', label: 'JSON', desc: '.json 配置', kind: 'text' },
  { format: 'sql', label: 'SQL', desc: '.sql 查询', kind: 'text' },
]

function SearchExcerpt({ text, query }: { text: string; query: string }) {
  const matches = literalMatches(text, query)
  let offset = 0
  return <>{matches.map(({ from, to }) => {
    const start = offset
    offset = to
    return <Fragment key={from}>{text.slice(start, from)}<mark>{text.slice(from, to)}</mark></Fragment>
  })}{text.slice(offset)}</>
}

export default function App() {
  const [theme, setTheme] = useState(readTheme)
  const [season, setSeason] = useState(readSeason)
  const resolvedSeason = useMemo(() => resolveSeason(season), [season])
  const [wrap, setWrap] = useState(readTextWrap)
  const [textZoom, setTextZoom] = useState(readTextZoom)
  const [mediaZoom, setMediaZoom] = useState(100)
  const textWrap = { wrap, toggleWrap: () => setWrap(value => !value) }
  const scale = textZoom / 100
  const mediaView = {
    scale: mediaZoom / 100,
    zoomBy: (step: ZoomStep) => {
      const active = session.current
      if (!active) return
      const kind = documentKind(active.path)
      if (kind === 'pdf' || kind === 'image') setMediaZoom(value => stepZoom(value, step, mediaZoomLimits[kind]))
    },
  }
  const [root, setRoot] = useState<string | null>(null)
  const [initializing, setInitializing] = useState(desktop)
  const [entries, setEntries] = useState<Entry[]>([])
  const [expanded, setExpanded] = useState(new Set<string>())
  const [selected, setSelected] = useState<Entry | null>(null)
  const [document, setDocument] = useState<DocumentSession | null>(null)
  const session = useRef<DocumentSession | null>(null)
  const [editorId, setEditorId] = useState(0)
  const [status, setStatus] = useState<SaveStatus>('saved')
  const [splitDocument, setSplitDocument] = useState<DocumentSession | null>(null)
  const splitSession = useRef<DocumentSession | null>(null)
  const [splitEditorId, setSplitEditorId] = useState(0)
  const [splitStatus, setSplitStatus] = useState<SaveStatus>('saved')
  const [splitReadOnly, setSplitReadOnly] = useState<'none' | 'left' | 'right'>('none')
  const [splitRatio, setSplitRatio] = useState(50)
  const splitWorkspace = useRef<HTMLDivElement>(null)
  const splitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const operationPending = useRef(false)
  const editorHost = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [sideVisible, setSideVisible] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [focusMode, setFocusMode] = useState(false)
  const [sideMode, setSideMode] = useState<'tree' | 'outline'>('tree')
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<{ query: string; hits: SearchHit[]; done: boolean }>({ query: '', hits: [], done: false })
  const [searchRevision, setSearchRevision] = useState(0)
  const searchAbort = useRef<AbortController>(null)
  const openFirstResult = useRef('')
  const [target, setTarget] = useState<SearchTarget>()
  const [recentLibraries, setRecentLibraries] = useState<string[]>([])
  const [pinnedWorkspaces, setPinnedWorkspaces] = useState<string[]>(loadPinnedWorkspaces)
  const searchInput = useRef<HTMLInputElement>(null)
  const queryRef = useRef('')
  const [searchIndex, setSearchIndex] = useState(0)
  const [headings, setHeadings] = useState<Heading[]>([])
  const [menu, setMenu] = useState<
    | { type: 'create' }
    | { type: 'entry'; entry: Entry }
    | { type: 'tab'; path: string; x: number; y: number }
    | { type: 'workspace'; anchor: 'sidebar' | 'topbar' }
    | null
  >(null)
  const [modal, setModal] = useState<Modal | null>(null)
  const [input, setInput] = useState('')
  const [newFormat, setNewFormat] = useState<NewFileFormat>('txt')
  const [versions, setVersions] = useState<HistoryItem[]>([])
  const [trash, setTrash] = useState<TrashItem[]>([])
  const [dragged, setDragged] = useState('')
  const [drop, setDrop] = useState<string | null>(null)

  // Workspace ergonomic states: tabs, recents, favorites, navigation history, toasts
  const [openTabs, setOpenTabs] = useState<string[]>([])
  const [recents, setRecents] = useState<RecentFile[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [navHistory, setNavHistory] = useState<string[]>([])
  const [navIndex, setNavIndex] = useState(-1)
  const navLock = useRef(false)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const toastSeq = useRef(0)

  const documents = useMemo(() => allDocuments(entries), [entries])
  const documentSet = useMemo(() => new Set(documents.map(doc => doc.path)), [documents])

  function showToast(message: string, actionLabel?: string, onAction?: () => void) {
    const id = ++toastSeq.current
    setToasts(current => [...current.slice(-2), { id, message, actionLabel, onAction }])
    window.setTimeout(() => {
      setToasts(current => current.filter(item => item.id !== id))
    }, actionLabel ? 5000 : 2600)
  }

  function dismissToast(id: number) {
    setToasts(current => current.filter(item => item.id !== id))
  }

  useEffect(() => { saveViewPreferences(wrap, textZoom) }, [wrap, textZoom])
  useEffect(() => {
    try { window.localStorage.setItem(sidebarWidthKey, String(sidebarWidth)) } catch { /* Width still works for this session. */ }
  }, [sidebarWidth])

  // Persist workspace tabs, recents, and pinned files per library
  useEffect(() => {
    if (!root) return
    saveWorkspaceState(root, {
      tabs: openTabs,
      activePath: document?.path ?? null,
      recents,
      pinned,
    })
  }, [root, openTabs, document?.path, recents, pinned])

  useLayoutEffect(() => {
    const appearance = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      window.document.documentElement.dataset.theme = theme === 'system'
        ? appearance.matches ? 'obsidian' : 'cloud'
        : theme
    }
    apply()
    saveTheme(theme)
    if (desktop) {
      const nativeTheme = theme === 'system' ? null : isDarkTheme(theme) ? 'dark' : 'light'
      void getCurrentWindow().setTheme(nativeTheme).catch(() => { /* CSS still applies. */ })
    }
    if (theme === 'system') {
      appearance.addEventListener('change', apply)
      return () => appearance.removeEventListener('change', apply)
    }
  }, [theme])

  useLayoutEffect(() => {
    window.document.documentElement.dataset.season = resolvedSeason
    saveSeason(season)
  }, [season, resolvedSeason])

  async function refresh() {
    const list = await api.entries()
    setEntries(list)
    return list
  }

  async function restoreLibraryWorkspace(libraryPath: string, list: Entry[]) {
    const valid = new Set(allDocuments(list).map(entry => entry.path))
    const saved = loadWorkspaceState(libraryPath)
    const validTabs = pruneMissingPaths(saved.tabs, valid)
    const validRecents = saved.recents.filter(item => valid.has(item.path))
    const validPinned = pruneMissingPaths(saved.pinned, valid)
    setOpenTabs(validTabs)
    setRecents(validRecents)
    setPinned(validPinned)
    setNavHistory([])
    setNavIndex(-1)
    if (saved.activePath && valid.has(saved.activePath)) {
      try {
        await load(saved.activePath)
      } catch {
        // Fallback to launchpad if the previously open file cannot be read.
      }
    }
  }

  useEffect(() => {
    if (!desktop) return
    void api.current().then(async path => {
      if (path) {
        const [list, recentsList] = await Promise.all([refresh(), api.recentLibraries().catch(() => [] as string[])])
        setRoot(path)
        setRecentLibraries(recentsList)
        await restoreLibraryWorkspace(path, list)
      }
    }).catch(error => setError(explain(error))).finally(() => setInitializing(false))
  }, [])

  const searchQuery = query.trim()
  const hits = searchResults.query === searchQuery ? searchResults.hits : emptyHits
  const searching = !!searchQuery && (searchResults.query !== searchQuery || !searchResults.done)

  useEffect(() => {
    if (!root || !searchQuery) return
    const controller = new AbortController()
    searchAbort.current = controller
    const runSearch = async () => {
      let latest: SearchHit[] = []
      if (session.current?.dirty) {
        try { await flushRef.current(false) }
        catch (error) { if (!controller.signal.aborted) setError(explain(error)) }
      }
      if (controller.signal.aborted) return
      try {
        await searchLibrary(searchQuery, allDocuments(entries), controller.signal, hits => {
          latest = hits
          setSearchResults({ query: searchQuery, hits, done: false })
        })
        if (!controller.signal.aborted) setSearchResults({ query: searchQuery, hits: latest, done: true })
      } catch (error) {
        if (controller.signal.aborted) return
        setSearchResults({ query: searchQuery, hits: latest, done: true })
        setError(explain(error))
      }
    }
    const delay = setTimeout(() => { void runSearch() }, 180)
    return () => { controller.abort(); clearTimeout(delay) }
  }, [root, searchQuery, entries, searchRevision])

  function updateSearch(value: string) {
    if (queryRef.current.trim() !== value.trim()) {
      searchAbort.current?.abort()
      setSearchResults({ query: '', hits: [], done: false })
      openFirstResult.current = ''
    }
    queryRef.current = value
    setQuery(value)
    setSearchIndex(0)
  }

  function focusEditor() {
    requestAnimationFrame(() => editorHost.current?.querySelector<HTMLElement>('[data-editor-focus]')?.focus({ preventScroll: true }))
  }

  function openSearchHit(hit: SearchHit) {
    const location = hit.location ?? (hit.content ? { kind: 'text' as const } : undefined)
    open(hit.path, false, location ? { query: searchQuery, location } : undefined)
  }

  function openSearchResult() {
    if (!searchQuery || working.current) return
    const hit = hits[Math.min(searchIndex, hits.length - 1)]
    if (hit) openSearchHit(hit)
    else if (searching) openFirstResult.current = searchQuery
  }

  useEffect(() => {
    if (openFirstResult.current !== searchQuery || !searchQuery) return
    if (hits[0] && !working.current) {
      openFirstResult.current = ''
      openSearchHit(hits[0])
    } else if (!searching) openFirstResult.current = ''
  }, [hits, searchQuery, searching, busy])

  async function flush(refreshSearch = true) {
    const active = session.current
    clearTimeout(timer.current)
    if (!active?.dirty) return
    setStatus('saving')
    try {
      await active.flush()
      if (active === session.current) {
        setStatus('saved')
        if (refreshSearch && queryRef.current.trim()) setSearchRevision(revision => revision + 1)
      }
    } catch (error) {
      if (active === session.current) setStatus('error')
      throw error
    }
  }

  async function flushSplit(refreshSearch = true) {
    const active = splitSession.current
    clearTimeout(splitTimer.current)
    if (!active?.dirty) return
    setSplitStatus('saving')
    try {
      await active.flush()
      if (active === splitSession.current) {
        setSplitStatus('saved')
        if (refreshSearch && queryRef.current.trim()) setSearchRevision(revision => revision + 1)
      }
    } catch (error) {
      if (active === splitSession.current) setSplitStatus('error')
      throw error
    }
  }

  async function flushAll(refreshSearch = true) {
    await Promise.all([flush(refreshSearch), flushSplit(refreshSearch)])
  }

  function stage(active: DocumentSession, write: () => Uint8Array | Promise<Uint8Array>, xlsxDraft?: () => Promise<Uint8Array>) {
    if (active !== session.current || leftReadOnly) return
    active.stage(write, xlsxDraft)
    setStatus('waiting')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void flush().catch(error => setError(explain(error)))
    }, 550)
  }

  function stageSplit(active: DocumentSession, write: () => Uint8Array | Promise<Uint8Array>, xlsxDraft?: () => Promise<Uint8Array>) {
    if (active !== splitSession.current || rightReadOnly) return
    active.stage(write, xlsxDraft)
    setSplitStatus('waiting')
    clearTimeout(splitTimer.current)
    splitTimer.current = setTimeout(() => {
      void flushSplit().catch(error => setError(explain(error)))
    }, 550)
  }

  function commitSheetField() {
    const field = editorHost.current?.querySelector<HTMLElement>('#cell-formula:focus, .sheet-grid input:focus')
    if (!field) return false
    field.blur()
    return true
  }

  function lockEditor() {
    const host = editorHost.current
    const focused = window.document.activeElement
    const active = session.current
    if (host && focused instanceof HTMLElement && host.contains(focused)) focused.blur()
    if (host) host.inert = true
    return () => {
      if (host) host.inert = false
      if (session.current && session.current !== active) focusEditor()
      else if (host && focused instanceof HTMLElement && host.contains(focused)) {
        requestAnimationFrame(() => {
          if (window.document.activeElement === window.document.body && !window.document.querySelector('dialog[open]')) {
            focused.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  async function run(action: () => Promise<void>, lockDocument = false) {
    if (working.current) return
    if (lockDocument && operationPending.current) {
      setError('当前文件正在处理，请稍后重试。')
      return
    }
    working.current = true
    setBusy(true)
    setError('')
    const unlock = lockDocument ? lockEditor() : undefined
    try { await action() }
    catch (error) { setError(explain(error)) }
    finally { unlock?.(); setBusy(false); working.current = false }
  }

  function recoverDraft() {
    void run(async () => {
      const active = session.current
      if (!active?.dirty) return
      clearTimeout(timer.current)
      const draft = await active.draft()
      const parent = parentOf(active.path)
      const name = nameOf(active.path)
      const title = Array.from(name.slice(0, name.lastIndexOf('.'))).slice(0, 48).join('')
      for (let index = 1; index <= 100; index += 1) {
        const suffix = index === 1 ? '' : ` ${index}`
        const name = `${title}（恢复草稿${suffix}）${draft.suffix}`
        try {
          const path = await api.createDraft(parent, name, draft.bytes)
          await load(path)
          await refresh()
          updateSearch('')
          setSideMode('tree')
          setModal(null)
          showToast('已另存恢复草稿')
          return
        } catch (error) {
          if (explain(error) !== '这个名称已存在。') throw error
        }
      }
      throw new Error('恢复草稿数量过多，请先为已有草稿重命名。')
    }, true)
  }

  function showDocument(active: DocumentSession | null) {
    if (!active || documentKind(active.path) === 'file') setFocusMode(false)
    if (!active) clearSplitState()
    setMediaZoom(100)
    setTarget(undefined)
    session.current = active
    setDocument(active)
    setEditorId(id => id + 1)
    setHeadings([])
    setStatus('saved')
  }

  function clearSplitState() {
    clearTimeout(splitTimer.current)
    splitSession.current = null
    setSplitDocument(null)
    setSplitStatus('saved')
    setSplitReadOnly('none')
  }

  function showSplitDocument(active: DocumentSession | null) {
    clearTimeout(splitTimer.current)
    splitSession.current = active
    setSplitDocument(active)
    setSplitEditorId(id => id + 1)
    setSplitStatus('saved')
  }

  function reveal(path: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      for (let parent = parentOf(path); parent; parent = parentOf(parent)) next.add(parent)
      return next
    })
  }

  function recordNavigation(path: string) {
    if (navLock.current) return
    setNavHistory(prev => {
      const sliced = prev.slice(0, navIndex + 1)
      if (sliced[sliced.length - 1] === path) return sliced
      const next = [...sliced, path].slice(-40)
      setNavIndex(next.length - 1)
      return next
    })
  }

  async function readSession(path: string) {
    const { bytes, version, text } = await api.read(path)
    const kind = documentKind(path)
    if (kind === 'note') {
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
      catch { throw new Error('这篇 Markdown 笔记需要使用 UTF-8 编码。') }
    }
    return { kind, doc: new DocumentSession(path, bytes, version, text) }
  }

  async function load(path: string, recordNav = true) {
    const { kind, doc } = await readSession(path)
    showDocument(doc)
    setSelected({ path, name: nameOf(path), kind, children: [] })
    reveal(path)
    setOpenTabs(tabs => recordOpenTab(tabs, path))
    setRecents(items => recordRecentFile(items, path))
    if (recordNav) recordNavigation(path)
  }

  function openSplit(path: string) {
    if (working.current) return
    if (splitSession.current?.path === path) return
    void run(async () => {
      if (path === session.current?.path) {
        await flush()
        if (splitReadOnly === 'none') setSplitReadOnly('right')
      }
      await flushSplit()
      const { doc } = await readSession(path)
      showSplitDocument(doc)
      setOpenTabs(tabs => recordOpenTab(tabs, path))
      setRecents(items => recordRecentFile(items, path))
    }, true)
  }

  function closeSplit(saveFirst = true) {
    if (!splitSession.current) return
    if (!saveFirst) { clearSplitState(); return }
    void run(async () => {
      await flushSplit()
      clearSplitState()
    }, true)
  }

  function swapSplit() {
    const left = session.current
    const right = splitSession.current
    if (!left || !right || working.current) return
    void run(async () => {
      await flushAll()
      const [nextLeft, nextRight] = await Promise.all([readSession(right.path), readSession(left.path)])
      session.current = nextLeft.doc
      setDocument(nextLeft.doc)
      setEditorId(id => id + 1)
      setHeadings([])
      setStatus('saved')
      splitSession.current = nextRight.doc
      setSplitDocument(nextRight.doc)
      setSplitEditorId(id => id + 1)
      setSplitStatus('saved')
      setSplitReadOnly(prev => prev === 'left' ? 'right' : prev === 'right' ? 'left' : 'none')
      setSelected({ path: nextLeft.doc.path, name: nameOf(nextLeft.doc.path), kind: nextLeft.kind, children: [] })
      reveal(nextLeft.doc.path)
    }, true)
  }

  function togglePaneReadOnly(side: 'left' | 'right') {
    if (!splitSession.current || working.current) return
    const isCurrentlyReadOnly = side === 'left' ? leftReadOnly : rightReadOnly
    const nextMode: 'none' | 'left' | 'right' = isCurrentlyReadOnly
      ? (sameSplitFile ? (side === 'left' ? 'right' : 'left') : 'none')
      : side
    void run(async () => {
      await flushAll()
      if (sameSplitFile && session.current && splitSession.current) {
        const [{ doc: leftDoc }, { doc: rightDoc }] = await Promise.all([
          readSession(session.current.path),
          readSession(splitSession.current.path),
        ])
        session.current = leftDoc
        setDocument(leftDoc)
        setEditorId(id => id + 1)
        setStatus('saved')
        splitSession.current = rightDoc
        setSplitDocument(rightDoc)
        setSplitEditorId(id => id + 1)
        setSplitStatus('saved')
      }
      setSplitReadOnly(nextMode)
    }, true)
  }

  function toggleSplit() {
    if (splitSession.current) { closeSplit(); return }
    const activePath = session.current?.path
    if (!activePath) return
    const otherTab = openTabs.find(tab => tab !== activePath)
    const fallbackDoc = otherTab ?? documents.find(doc => doc.path !== activePath)?.path ?? activePath
    openSplit(fallbackDoc)
  }

  function startSplitResize(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault()
    const container = splitWorkspace.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const onMove = (moveEvent: MouseEvent) => {
      const ratio = ((moveEvent.clientX - rect.left) / rect.width) * 100
      setSplitRatio(Math.min(75, Math.max(25, ratio)))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function open(path: string, revealResult = false, location?: SearchTarget, recordNav = true) {
    if (working.current) return
    function finishOpen() {
      if (location) setTarget(location)
      setModal(null)
      if (revealResult) {
        updateSearch('')
        setSideMode('tree')
      }
    }
    if (path === session.current?.path) {
      setSelected({ path, name: nameOf(path), kind: documentKind(path), children: [] })
      reveal(path)
      finishOpen()
      focusEditor()
      return
    }
    void run(async () => {
      await flush()
      await load(path, recordNav)
      finishOpen()
    }, true)
  }

  function navigateHistory(delta: -1 | 1) {
    const targetIndex = navIndex + delta
    if (targetIndex < 0 || targetIndex >= navHistory.length || working.current) return
    const nextPath = navHistory[targetIndex]
    if (!nextPath) return
    navLock.current = true
    setNavIndex(targetIndex)
    void run(async () => {
      try {
        await flush()
        await load(nextPath, false)
      } finally {
        navLock.current = false
      }
    }, true)
  }

  function applyTabClose(remaining: string[], fallbackPath?: string) {
    if (working.current) return
    const activePath = session.current?.path
    if (!activePath || remaining.includes(activePath)) {
      setOpenTabs(remaining)
      return
    }
    void run(async () => {
      await flush()
      setOpenTabs(remaining)
      if (fallbackPath) {
        await load(fallbackPath)
      } else {
        showDocument(null)
        setSelected(null)
      }
    }, true)
  }

  function closeTab(path: string) {
    const idx = openTabs.indexOf(path)
    if (idx < 0) return
    const remaining = openTabs.filter(item => item !== path)
    applyTabClose(remaining, remaining[Math.min(idx, remaining.length - 1)])
  }

  function closeOtherTabs(path: string) {
    if (!openTabs.includes(path)) return
    applyTabClose([path], path)
  }

  function closeTabsToRight(path: string) {
    const idx = openTabs.indexOf(path)
    if (idx < 0 || idx === openTabs.length - 1) return
    applyTabClose(openTabs.slice(0, idx + 1), path)
  }

  function closeAllTabs() {
    if (openTabs.length === 0) return
    applyTabClose([])
  }

  function togglePin(path: string) {
    const already = pinned.includes(path)
    setPinned(items => togglePinnedFile(items, path))
    showToast(already ? '已取消收藏' : '已添加到收藏夹')
  }

  function toggleWorkspaceMenu(anchor?: 'sidebar' | 'topbar') {
    const resolvedAnchor = anchor ?? (sideVisible ? 'sidebar' : 'topbar')
    setMenu(current => {
      if (current?.type === 'workspace' && (!anchor || current.anchor === resolvedAnchor)) return null
      return { type: 'workspace', anchor: resolvedAnchor }
    })
    void api.recentLibraries().then(setRecentLibraries).catch(error => setError(explain(error)))
  }

  function togglePinnedWorkspacePath(path: string) {
    setPinnedWorkspaces(current => {
      const next = current.includes(path) ? current.filter(item => item !== path) : [path, ...current]
      savePinnedWorkspaces(next)
      return next
    })
  }

  async function removeRecentWorkspace(path: string) {
    try {
      const updated = await api.removeRecentLibrary(path)
      setRecentLibraries(updated)
      setPinnedWorkspaces(current => {
        const next = current.filter(item => item !== path)
        savePinnedWorkspaces(next)
        return next
      })
    } catch (error) {
      setError(explain(error))
    }
  }

  async function revealCurrentWorkspace() {
    setMenu(null)
    try {
      await api.revealLibrary()
    } catch (error) {
      setError(explain(error))
    }
  }

  async function pickLibrary(recent?: string) {
    await run(async () => {
      if (!desktop) throw new Error('请在 ZNote 桌面窗口中选择本地文件夹。')
      await flushAll()
      const path = recent ? await api.switchLibrary(recent) : await api.select()
      if (!path) return
      setModal(null)
      setMenu(null)
      if (path === root) return
      showDocument(null)
      setRoot(path)
      setSelected(null)
      updateSearch('')
      setEntries([])
      setExpanded(new Set())
      setSideMode('tree')
      setSideVisible(true)
      setTrash([])
      setVersions([])
      const [list, recentsList] = await Promise.all([refresh(), api.recentLibraries().catch(() => [] as string[])])
      setRecentLibraries(recentsList)
      await restoreLibraryWorkspace(path, list)
      showToast(`已切换到「${nameOf(path) || path}」`)
    }, true)
  }

  const flushRef = useRef(flushAll)
  flushRef.current = flushAll

  useEffect(() => {
    if (!desktop) return
    let disposed = false
    let unlisten: (() => void) | undefined
    const currentWindow = getCurrentWindow()
    void currentWindow.onCloseRequested(async event => {
      event.preventDefault()
      if (working.current || operationPending.current) {
        setError('当前文件正在处理，请稍后关闭窗口。')
        return
      }
      working.current = true
      const unlock = lockEditor()
      try {
        await flushRef.current()
        await currentWindow.destroy()
      } catch (error) { setError(explain(error)) }
      finally { unlock(); working.current = false }
    }).then(stop => { if (disposed) stop(); else unlisten = stop })
      .catch(error => setError(explain(error)))
    return () => { disposed = true; unlisten?.() }
  }, [])

  function prompt(next: Modal, value = '') {
    setMenu(null)
    setInput(value)
    if (next.type === 'create') setNewFormat(next.kind === 'sheet' ? 'xlsx' : 'txt')
    if (next.type !== 'reload' && status !== 'error') setError('')
    setModal(next)
  }

  function changeFocusMode(enabled: boolean) {
    const active = session.current
    if (enabled && (!active || documentKind(active.path) === 'file')) return
    setFocusMode(enabled)
    setMenu(null)
    focusEditor()
  }

  const hotkeys = useRef<(event: KeyboardEvent) => void>(() => {})
  hotkeys.current = event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
    if (modal || window.document.querySelector('dialog[open]')) return
    if (event.key === 'Escape' && menu) { setMenu(null); return }
    if (event.key === 'Escape' && focusMode) {
      event.preventDefault()
      changeFocusMode(false)
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !root) return
    const step = zoomKey(event)
    const active = session.current
    if (step !== undefined && active) {
      const kind = documentKind(active.path)
      if (kind !== 'file') {
        event.preventDefault()
        if (kind === 'pdf' || kind === 'image') mediaView.zoomBy(step)
        else setTextZoom(value => stepZoom(value, step, textZoomLimits))
        return
      }
    }
    const key = event.key.toLowerCase()
    if (key === 'n' && !event.shiftKey) {
      event.preventDefault()
      prompt({ type: 'create', kind: 'note' })
    } else if (key === 'n' && event.shiftKey) {
      event.preventDefault()
      create('note')
    } else if (key === 'j' && event.shiftKey && active && documentKind(active.path) !== 'file') {
      event.preventDefault()
      changeFocusMode(!focusMode)
    } else if (key === 'f' && event.shiftKey) {
      event.preventDefault()
      setFocusMode(false)
      setSideVisible(true)
      requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select() })
    } else if (key === 'o' && !event.shiftKey && root) {
      event.preventDefault()
      toggleWorkspaceMenu()
    } else if ((key === 'o' && event.shiftKey) || (key === 'p' && !event.shiftKey)) {
      event.preventDefault()
      prompt({ type: 'quick', initialQuery: '' })
    } else if (key === 'p' && event.shiftKey) {
      event.preventDefault()
      prompt({ type: 'quick', initialQuery: '>' })
    } else if (key === 'w' && !event.shiftKey && active) {
      event.preventDefault()
      closeTab(active.path)
    } else if (event.key === '[' && !event.shiftKey) {
      event.preventDefault()
      navigateHistory(-1)
    } else if (event.key === ']' && !event.shiftKey) {
      event.preventDefault()
      navigateHistory(1)
    } else if (key === 's' && !event.shiftKey) {
      event.preventDefault()
      if (commitSheetField()) focusEditor()
      void flushAll().then(() => { setError(''); showToast('已保存') }).catch(error => setError(explain(error)))
    } else if (key === 'l' && event.shiftKey) {
      event.preventDefault()
      if (focusMode) {
        setFocusMode(false)
        setSideVisible(true)
      } else setSideVisible(visible => !visible)
    }
  }
  useEffect(() => {
    const handle = (event: KeyboardEvent) => hotkeys.current(event)
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])

  function destination() {
    if (!selected) return ''
    return selected.kind === 'folder' ? selected.path : parentOf(selected.path)
  }

  function create(kind: NewEntryKind, name?: string, explicitFormat?: NewFileFormat) {
    if (name !== undefined && !name.trim()) return
    void run(async () => {
      await flush()
      const format: NewEntryKind | NewFileFormat = kind === 'folder'
        ? 'folder'
        : (explicitFormat ?? (name === undefined ? 'txt' : newFormat))
      const bytes = format === 'xlsx' ? await (await import('./workbook')).createWorkbook() : undefined
      const path = name === undefined
        ? await api.createUntitled(destination(), format === 'folder' ? 'txt' : format, bytes)
        : await api.create(destination(), name, format, bytes)
      await refresh()
      reveal(path)
      updateSearch('')
      setSideVisible(true)
      setSideMode('tree')
      if (kind === 'folder') {
        setSelected({ path, kind, name: nameOf(path), children: [] })
        setExpanded(current => new Set([...current, path]))
        showToast(`已新建文件夹「${nameOf(path)}」`)
      } else {
        await load(path)
      }
      setModal(null)
    }, true)
  }

  function renameCurrent() {
    const path = session.current?.path
    if (path) prompt({ type: 'rename', entry: { path, name: nameOf(path), kind: documentKind(path), children: [] } }, displayName(path))
  }

  function rename(event: FormEvent, entry: Entry) {
    event.preventDefault()
    if (!input.trim()) return
    void run(async () => {
      await flushAll()
      const target = await api.rename(entry.path, input)
      const old = session.current
      const oldSplit = splitSession.current
      setOpenTabs(tabs => tabs.map(path => remapPath(path, entry.path, target)))
      setRecents(items => items.map(item => ({ ...item, path: remapPath(item.path, entry.path, target) })))
      setPinned(items => items.map(path => remapPath(path, entry.path, target)))
      setNavHistory(items => items.map(path => remapPath(path, entry.path, target)))
      if (old && isInside(old.path, entry.path)) await load(target + old.path.slice(entry.path.length), false)
      else if (selected && isInside(selected.path, entry.path)) {
        const path = target + selected.path.slice(entry.path.length)
        setSelected({ ...selected, path, name: nameOf(path) })
      }
      if (oldSplit && isInside(oldSplit.path, entry.path)) {
        const { doc } = await readSession(target + oldSplit.path.slice(entry.path.length))
        showSplitDocument(doc)
      }
      setExpanded(paths => new Set([...paths].map(path => isInside(path, entry.path) ? target + path.slice(entry.path.length) : path)))
      await refresh()
      setModal(null)
      showToast(`已重命名为「${nameOf(target)}」`)
    }, true)
  }

  function move(event: DragEvent, parent: string) {
    if (!dragged) return
    event.preventDefault()
    event.stopPropagation()
    const source = dragged
    setDragged('')
    setDrop(null)
    if (parentOf(source) === parent) return
    void run(async () => {
      await flushAll()
      const path = await api.move(source, parent)
      setOpenTabs(tabs => tabs.map(item => remapPath(item, source, path)))
      setRecents(items => items.map(item => ({ ...item, path: remapPath(item.path, source, path) })))
      setPinned(items => items.map(item => remapPath(item, source, path)))
      setNavHistory(items => items.map(item => remapPath(item, source, path)))
      await refresh()
      if (session.current?.path === source) await load(path, false)
      if (splitSession.current?.path === source) {
        const { doc } = await readSession(path)
        showSplitDocument(doc)
      }
      reveal(path)
      showToast(`已移动到「${parent || nameOf(root ?? '')}」`)
    }, true)
  }

  function moveToTrash(entry: Entry) {
    void run(async () => {
      await flushAll()
      await api.trash(entry.path)
      const remainingTabs = openTabs.filter(path => !isInside(path, entry.path))
      setOpenTabs(remainingTabs)
      setRecents(items => items.filter(item => !isInside(item.path, entry.path)))
      setPinned(items => items.filter(path => !isInside(path, entry.path)))
      setNavHistory(items => items.filter(path => !isInside(path, entry.path)))
      if (splitSession.current && isInside(splitSession.current.path, entry.path)) clearSplitState()
      if (session.current && isInside(session.current.path, entry.path)) {
        if (remainingTabs.length > 0) await load(remainingTabs[remainingTabs.length - 1], false)
        else showDocument(null)
      }
      if (selected && isInside(selected.path, entry.path)) setSelected(null)
      await refresh()
      setModal(null)
      showToast(`已移到回收站「${entry.name}」`, '撤销', () => {
        void run(async () => {
          const items = await api.listTrash()
          const match = items.find(item => item.path === entry.path) ?? items[0]
          if (!match) return
          const restored = await api.restoreTrash(match.id)
          await refresh()
          reveal(restored)
          if (entry.kind !== 'folder') await load(restored)
          showToast(`已恢复「${nameOf(restored)}」`)
        }, true)
      })
    }, true)
  }

  function showTrash() {
    void run(async () => {
      setTrash(await api.listTrash())
      prompt({ type: 'recycle' })
    })
  }

  function showHistory() {
    void run(async () => {
      if (!session.current) return
      await flush()
      setVersions(await api.history(session.current.path))
      prompt({ type: 'history' })
    }, true)
  }

  function toggleFolder(entry: Entry) {
    setSelected(entry)
    setExpanded(paths => {
      const next = new Set(paths)
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      return next
    })
  }

  function selectBreadcrumbFolder(folderPath: string) {
    setSideVisible(true)
    setSideMode('tree')
    updateSearch('')
    setSelected({ path: folderPath, name: nameOf(folderPath), kind: 'folder', children: [] })
    reveal(folderPath)
    setExpanded(prev => new Set([...prev, folderPath]))
  }

  function revealActiveInTree() {
    if (!document) return
    setSideVisible(true)
    setSideMode('tree')
    updateSearch('')
    reveal(document.path)
    setSelected({ path: document.path, name: nameOf(document.path), kind: documentKind(document.path), children: [] })
  }

  function tree(items: Entry[], level = 0) {
    return items.map(entry => {
      const folder = entry.kind === 'folder'
      const openFolder = expanded.has(entry.path)
      const isPinned = !folder && pinned.includes(entry.path)
      return (
        <div key={entry.path} role="none">
          <div
            className={'tree-row' + (selected?.path === entry.path ? ' is-selected' : '') + (document?.path === entry.path ? ' is-open' : '') + (drop === entry.path ? ' is-drop' : '')}
            style={{ paddingLeft: 6 + level * 15 }}
            onDragOver={event => {
              if (!folder || !dragged) return
              event.preventDefault()
              event.stopPropagation()
              setDrop(entry.path)
            }}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null)
            }}
            onDrop={event => { if (folder) move(event, entry.path) }}
          >
            <button
              className="tree-label"
              type="button"
              title={entry.path}
              aria-expanded={folder ? openFolder : undefined}
              draggable={!folder}
              onDragStart={event => {
                setDragged(entry.path)
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', entry.path)
              }}
              onDragEnd={() => { setDragged(''); setDrop(null) }}
              aria-current={!folder && document?.path === entry.path ? 'page' : undefined}
              onClick={() => folder ? toggleFolder(entry) : open(entry.path)}
              onContextMenu={event => { event.preventDefault(); setSelected(entry); setMenu({ type: 'entry', entry }) }}
            >
              <span className="tree-caret">{folder && (openFolder ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}</span>
              <KindIcon kind={entry.kind} size={15} />
              <span>{folder ? entry.name : displayName(entry.name)}</span>
            </button>
            <button
              className="icon-button row-menu"
              aria-label={`${entry.name}的操作`}
              onClick={() => { setSelected(entry); setMenu(menu?.type === 'entry' && menu.entry.path === entry.path ? null : { type: 'entry', entry }) }}
            ><MoreHorizontal size={15} /></button>
            {menu?.type === 'entry' && menu.entry.path === entry.path && (
              <div className="popover entry-popover">
                {folder && <>
                  <button onClick={() => prompt({ type: 'create', kind: 'note' })}><FilePlus2 size={14} /> 在此新建笔记</button>
                  <button onClick={() => prompt({ type: 'create', kind: 'sheet' })}><FileSpreadsheet size={14} /> 在此新建表格</button>
                  <button onClick={() => prompt({ type: 'create', kind: 'folder' })}><FolderPlus size={14} /> 在此新建文件夹</button>
                  <hr />
                </>}
                {!folder && <button onClick={() => { setMenu(null); open(entry.path) }}><FileText size={14} /> 在左侧打开</button>}
                {!folder && <button onClick={() => { setMenu(null); openSplit(entry.path) }}><Columns2 size={14} /> 在右侧分屏打开</button>}
                {!folder && <button onClick={() => { setMenu(null); togglePin(entry.path) }}>
                  <Star size={14} fill={isPinned ? 'currentColor' : 'none'} style={isPinned ? { color: 'var(--star)' } : undefined} />
                  {isPinned ? '取消收藏' : '收藏置顶'}
                </button>}
                <button onClick={() => prompt({ type: 'rename', entry }, entry.name)}><Pencil size={14} /> 重命名</button>
                <button onClick={() => { setMenu(null); void run(async () => { await flush(); await api.openSystemEntry(entry.path, true) }, true) }}><FolderOpen size={14} /> 在 Finder 中显示</button>
                {!folder && <button onClick={() => { setMenu(null); void run(async () => { await flush(); await api.openSystemEntry(entry.path, false) }, true) }}><BookOpen size={14} /> 系统默认应用打开</button>}
                {entry.kind === 'office' && <button onClick={() => { setMenu(null); void run(() => api.quickLook(entry.path)) }}><Maximize2 size={14} /> 快速查看</button>}
                <hr />
                <button className="danger-text" onClick={() => prompt({ type: 'trash', entry })}><Trash2 size={14} /> 移到回收站</button>
              </div>
            )}
          </div>
          {folder && openFolder && <div className="tree-children">{tree(entry.children, level + 1)}</div>}
        </div>
      )
    })
  }

  const openKind = document && documentKind(document.path)
  const editableOpen = openKind === 'note' || openKind === 'text' || openKind === 'sheet'
  const pathParts = document?.path.split('/') ?? []
  const sameSplitFile = !!splitDocument && splitDocument.path === document?.path
  const effectiveSplitReadOnly = !splitDocument
    ? 'none'
    : sameSplitFile && splitReadOnly === 'none'
    ? 'right'
    : splitReadOnly
  const leftReadOnly = effectiveSplitReadOnly === 'left'
  const rightReadOnly = effectiveSplitReadOnly === 'right'

  function renderDocumentView(
    doc: DocumentSession,
    keyId: number,
    onStage: (write: () => Uint8Array | Promise<Uint8Array>, xlsxDraft?: () => Promise<Uint8Array>) => void,
    options?: {
      readOnly?: boolean
      target?: SearchTarget
      onOutline?: (headings: Heading[]) => void
      onPending?: (pending: boolean) => void
    },
  ) {
    const kind = documentKind(doc.path)
    return (
      <Suspense fallback={<div className="center-state">正在打开文件…</div>}>
        {kind === 'text'
          ? <TextEditor key={keyId} textWrap={textWrap} scale={scale} readOnly={options?.readOnly} target={options?.target} path={doc.path} text={doc.text ?? ''} onError={error => setError(explain(error))} onChange={write => onStage(write)} />
          : kind === 'note'
          ? <NoteEditor key={keyId} textWrap={textWrap} scale={scale} readOnly={options?.readOnly} target={options?.target} path={doc.path} bytes={doc.bytes} onChange={write => onStage(write)} onOutline={options?.onOutline ?? (() => {})}
              workbooks={documents.filter(entry => entry.kind === 'sheet')}
              onError={error => setError(explain(error))} onOpen={open}
              onAttachment={pending => options?.onPending?.(pending)} />
          : kind === 'sheet'
          ? <SheetEditor key={keyId} scale={scale} readOnly={options?.readOnly} target={options?.target} path={doc.path} bytes={doc.bytes} text={doc.text}
              onChange={(write, draft) => onStage(write, draft)}
              onPending={pending => options?.onPending?.(pending)} onError={error => setError(explain(error))} />
          : <FilePreview key={keyId} textWrap={textWrap} mediaView={mediaView} target={options?.target} path={doc.path} bytes={doc.bytes} onError={error => setError(explain(error))} />}
      </Suspense>
    )
  }
  const highlightedSearch = hits[Math.min(searchIndex, hits.length - 1)]
  const focusResult = (id: string) => window.document.getElementById(id)?.scrollIntoView({ block: 'nearest' })
  const closeModal = () => {
    if (working.current) return
    setModal(null)
    if (status !== 'error') setError('')
  }
  const statusText = { saved: '已保存', waiting: '待保存', saving: '保存中', error: '保存失败' }[status]
  const isCurrentPinned = !!document && pinned.includes(document.path)
  const validPinned = pinned.filter(path => documentSet.has(path))
  const validRecents = recents.filter(item => documentSet.has(item.path))

  const paletteCommands: PaletteCommand[] = useMemo(() => [
    { id: 'quick-note', label: '一键新建未命名笔记 (.txt)', detail: '立即在当前目录创建默认纯文本笔记', shortcut: '⌘⇧N', icon: <Sparkles size={15} />, run: () => create('note', undefined, 'txt') },
    { id: 'quick-md', label: '一键新建 Markdown 笔记 (.md)', detail: '立即在当前目录创建未命名 Markdown', icon: <FileText size={15} />, run: () => create('note', undefined, 'md') },
    { id: 'new-file', label: '新建笔记（自选格式）', detail: '默认 .txt，可选 Markdown、Excel 与代码', shortcut: '⌘N', icon: <FilePlus2 size={15} />, run: () => prompt({ type: 'create', kind: 'note' }) },
    { id: 'new-sheet', label: '新建 Excel 表格', detail: '创建 .xlsx 电子表格', icon: <FileSpreadsheet size={15} />, run: () => prompt({ type: 'create', kind: 'sheet' }) },
    { id: 'new-folder', label: '新建文件夹', detail: '在当前目录创建子目录', icon: <FolderPlus size={15} />, run: () => prompt({ type: 'create', kind: 'folder' }) },
    { id: 'search', label: '全文搜索笔记库', detail: '搜索文件名、正文、表格与 PDF', shortcut: '⌘⇧F', icon: <Search size={15} />, run: () => { setFocusMode(false); setSideVisible(true); requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select() }) } },
    { id: 'focus', label: focusMode ? '退出专注模式' : '进入专注模式', detail: '隐藏界面干扰，沉浸写作', shortcut: '⌘⇧J', icon: focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />, disabled: !document || openKind === 'file', run: () => changeFocusMode(!focusMode) },
    { id: 'sidebar', label: sideVisible ? '隐藏侧边栏' : '显示侧边栏', shortcut: '⌘⇧L', icon: <PanelLeft size={15} />, run: () => setSideVisible(v => !v) },
    { id: 'pin', label: isCurrentPinned ? '取消收藏当前文件' : '收藏当前文件', icon: <Star size={15} />, disabled: !document, run: () => { if (document) togglePin(document.path) } },
    { id: 'wrap', label: wrap ? '关闭自动换行' : '开启自动换行', icon: <WrapText size={15} />, run: () => setWrap(v => !v) },
    { id: 'zoom-reset', label: '恢复默认显示比例 (100%)', shortcut: '⌘0', icon: <Maximize2 size={15} />, run: () => { setTextZoom(100); setMediaZoom(100) } },
    { id: 'theme', label: '切换外观主题', detail: `当前：${themes[theme]} · ${seasons[season]}`, icon: <Palette size={15} />, run: () => prompt({ type: 'theme' }) },
    { id: 'history', label: '查看当前文件历史版本', icon: <History size={15} />, disabled: !editableOpen, run: () => showHistory() },
    { id: 'libraries', label: '切换工作区', detail: root ?? undefined, shortcut: '⌘O', icon: <Folders size={15} />, run: () => toggleWorkspaceMenu() },
    { id: 'trash', label: '打开回收站', icon: <Trash2 size={15} />, run: () => showTrash() },
    { id: 'shortcuts', label: '查看所有快捷键', icon: <Keyboard size={15} />, run: () => prompt({ type: 'shortcuts' }) },
  ], [focusMode, document, openKind, sideVisible, isCurrentPinned, wrap, theme, season, editableOpen, root])

  return (
    <div className="app-shell" data-focus-mode={focusMode ? 'on' : undefined} onClick={event => {
      if (menu && !(event.target as HTMLElement).closest('.popover, .menu-trigger, .tree-row')) setMenu(null)
    }}>
      {sideVisible && (
        <aside className="sidebar" style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
          <SeasonAmbient season={resolvedSeason} variant="sidebar" />
          <div className="brand">
            <div className="brand-mark"><BookOpen size={16} strokeWidth={2.3} /></div>
            <span>ZNote</span>
            {resolvedSeason !== 'none' && (
              <button
                type="button"
                className="brand-season"
                onClick={() => prompt({ type: 'theme' })}
                title={`${seasonMeta[resolvedSeason].short} · ${seasonMeta[resolvedSeason].label}（${seasonMeta[resolvedSeason].tagline}）`}
                aria-label={`当前季节点缀：${seasonMeta[resolvedSeason].short} ${seasonMeta[resolvedSeason].label}`}
              >
                <SeasonIcon season={resolvedSeason} size={12} />
                <span>{seasonMeta[resolvedSeason].short}</span>
              </button>
            )}
            <button className="icon-button collapse" aria-label="隐藏侧栏" title="隐藏侧栏 ⌘⇧L" onClick={() => setSideVisible(false)}><PanelLeft size={16} /></button>
          </div>
          {root && <>
            <div className="workspace-switcher-host">
              <WorkspaceTrigger
                root={root}
                open={menu?.type === 'workspace' && menu.anchor === 'sidebar'}
                busy={busy}
                onToggle={() => toggleWorkspaceMenu('sidebar')}
              />
              {menu?.type === 'workspace' && menu.anchor === 'sidebar' && (
                <WorkspacePopover
                  anchor="sidebar"
                  root={root}
                  recents={recentLibraries}
                  pinned={pinnedWorkspaces}
                  busy={busy}
                  onSelect={path => {
                    if (path === root) setMenu(null)
                    else void pickLibrary(path)
                  }}
                  onOpenOther={() => { setMenu(null); void pickLibrary() }}
                  onTogglePin={togglePinnedWorkspacePath}
                  onRemove={path => void removeRecentWorkspace(path)}
                  onReveal={() => void revealCurrentWorkspace()}
                  onClose={() => setMenu(null)}
                />
              )}
            </div>
            <div className="search-box">
              <Search size={15} />
              <input ref={searchInput} aria-label="搜索笔记库" title="搜索笔记库 ⌘⇧F"
                placeholder="搜索文件名或正文…" value={query} onChange={event => updateSearch(event.target.value)}
                role="combobox" aria-expanded={!!searchQuery} aria-autocomplete="list"
                aria-controls={searchQuery ? 'library-results' : undefined}
                aria-activedescendant={highlightedSearch ? `search-hit-${Math.min(searchIndex, hits.length - 1)}` : undefined}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === 'Escape') {
                    event.preventDefault(); updateSearch(''); focusEditor()
                  } else if (event.key === 'Enter' && searchQuery) {
                    event.preventDefault(); void openSearchResult()
                  } else {
                    const next = nextListIndex(event.key, hits.length, searchIndex)
                    if (next !== null) {
                      event.preventDefault(); setSearchIndex(next); focusResult(`search-hit-${next}`)
                    }
                  }
                }} />
              {query ? <button className="icon-button" aria-label="清空搜索" onClick={() => { updateSearch(''); searchInput.current?.focus() }}><X size={13} /></button>
                : <button className="keycap" title="快速打开与命令面板 ⌘P" onClick={() => prompt({ type: 'quick', initialQuery: '' })}>⌘P</button>}
            </div>
            <div className="sidebar-tabs">
              <button className={sideMode === 'tree' ? 'active' : ''} onClick={() => { updateSearch(''); setSideMode('tree') }}><FolderOpen size={14} /> 文件</button>
              <button className={sideMode === 'outline' ? 'active' : ''} onClick={() => { updateSearch(''); setSideMode('outline') }}>
                <ListTree size={14} /> 大纲
                {headings.length > 0 && <span className="outline-badge">{headings.length}</span>}
              </button>
              <div className="sidebar-add">
                <div className="create-split">
                  <button className="icon-button" disabled={busy} aria-label="一键新建笔记" title="一键新建未命名笔记 (.txt) ⌘⇧N" onClick={() => create('note', undefined, 'txt')}><Plus size={16} /></button>
                  <button className="icon-button menu-trigger" aria-expanded={menu?.type === 'create'} aria-label="更多新建选项" title="更多新建选项" onClick={() => setMenu(menu?.type === 'create' ? null : { type: 'create' })}><ChevronDown size={13} /></button>
                </div>
                {menu?.type === 'create' && <div className="popover new-popover">
                  <button onClick={() => { setMenu(null); create('note', undefined, 'txt') }}><Sparkles size={14} /> 快速新建文本 (.txt) <kbd>⌘⇧N</kbd></button>
                  <button onClick={() => { setMenu(null); create('note', undefined, 'md') }}><FileText size={14} /> 快速新建 Markdown (.md)</button>
                  <button onClick={() => prompt({ type: 'create', kind: 'note' })}><FilePlus2 size={14} /> 新建笔记（选格式）… <kbd>⌘N</kbd></button>
                  <button onClick={() => prompt({ type: 'create', kind: 'sheet' })}><FileSpreadsheet size={14} /> 新建表格…</button>
                  <button onClick={() => prompt({ type: 'create', kind: 'folder' })}><FolderPlus size={14} /> 新建文件夹…</button>
                </div>}
              </div>
            </div>
            <div className="sidebar-scroll">
              {query.trim() ? (
                <div className="search-results" id="library-results" role="listbox" aria-label="搜索结果" aria-busy={searching}>
                  {hits.map((hit, index) => (
                    <button key={hit.path} id={`search-hit-${index}`} role="option"
                      aria-selected={hit === highlightedSearch} onClick={() => { setSearchIndex(index); openSearchHit(hit) }}>
                      <KindIcon kind={documentKind(hit.path)} size={15} />
                      <span><strong>{displayName(hit.name)}</strong><small>{hit.path}</small>{hit.snippet && <small><SearchExcerpt text={hit.snippet} query={searchQuery} /></small>}</span>
                    </button>
                  ))}
                  {searching ? <p className="side-empty" role="status">正在搜索正文…</p> : !hits.length && <p className="side-empty">没有匹配的结果</p>}
                </div>
              ) : sideMode === 'outline' ? (
                <div className="outline">{headings.length ? headings.map(heading => (
                  <button key={heading.id} className={heading.level === 1 ? 'outline-level-1' : undefined}
                    style={{ paddingLeft: 10 + (heading.level - 1) * 12 }} onClick={() =>
                      window.document.getElementById(heading.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                    }>{heading.text}</button>
                )) : <p className="side-empty">当前笔记还没有标题。输入 # 即可自动生成文档大纲。</p>}</div>
              ) : <>
                {validPinned.length > 0 && (
                  <div className="pinned-section">
                    <div className="section-heading"><Star size={12} fill="currentColor" /> 已收藏</div>
                    <div className="tree">
                      {validPinned.map(path => (
                        <div key={path} className={'tree-row' + (document?.path === path ? ' is-open is-selected' : '')} style={{ paddingLeft: 8 }}>
                          <button className="tree-label" type="button" title={path} onClick={() => open(path)}>
                            <KindIcon kind={documentKind(path)} size={15} />
                            <span>{displayName(path)}</span>
                          </button>
                          <button className="icon-button row-menu" title="取消收藏" aria-label={`取消收藏 ${displayName(path)}`} onClick={() => togglePin(path)}>
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className={`root-row${drop === '' ? ' is-drop' : ''}`} onDragOver={event => {
                  if (dragged) { event.preventDefault(); setDrop('') }
                }} onDragLeave={() => setDrop(null)} onDrop={event => move(event, '')}>
                  <button className={!selected ? 'root-label current' : 'root-label'} title={root} onClick={() => { setSelected(null); setMenu(null) }}>
                    <FolderOpen size={15} /> <span>{nameOf(root) || root}</span>
                  </button>
                  <div className="root-actions">
                    {document && <button className="icon-button" title="定位当前文件" aria-label="定位当前文件" onClick={revealActiveInTree}><Crosshair size={13} /></button>}
                    {expanded.size > 0 && <button className="icon-button" title="折叠全部文件夹" aria-label="折叠全部文件夹" onClick={() => setExpanded(new Set())}><FolderMinus size={13} /></button>}
                    <button className="icon-button" title="刷新文件目录" aria-label="刷新文件目录" onClick={() => void run(async () => { await refresh(); showToast('目录已刷新') })}><RefreshCw size={13} /></button>
                  </div>
                </div>
                <div className="tree">{entries.length ? tree(entries) : <p className="side-empty">此文件夹暂无笔记，点右上角 + 开始写作</p>}</div>
              </>}
            </div>
          </>}
          <div className="sidebar-footer">
            <button className="theme-trigger" type="button" title={`外观：${themes[theme]} · 季节：${seasons[season]}`} aria-haspopup="dialog" aria-label="外观主题"
              onClick={() => prompt({ type: 'theme' })}><Palette size={15} /> {themes[theme]}</button>
            <div className="sidebar-footer-right">
              {root && <button className="icon-button" onClick={() => prompt({ type: 'quick', initialQuery: '>' })} aria-label="命令面板" title="命令面板 ⌘⇧P"><Terminal size={15} /></button>}
              <button className="icon-button" onClick={() => prompt({ type: 'shortcuts' })} aria-label="快捷键速查" title="快捷键速查"><Keyboard size={15} /></button>
              {root && <button className="icon-button" onClick={showTrash} aria-label="回收站" title="回收站"><Trash2 size={15} /></button>}
            </div>
          </div>
          <div className="sidebar-resizer" role="separator" tabIndex={0} aria-label="调整侧栏宽度"
            aria-orientation="vertical" aria-valuemin={minSidebarWidth} aria-valuemax={maxSidebarWidth} aria-valuenow={sidebarWidth}
            title="拖动调整侧栏宽度"
            onPointerDown={event => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={event => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                setSidebarWidth(clampSidebarWidth(event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left))
              }
            }}
            onKeyDown={event => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                setSidebarWidth(width => clampSidebarWidth(width + (event.key === 'ArrowRight' ? 10 : -10)))
              }
            }} />
        </aside>
      )}
      <main className="main-pane">
        <header className="topbar" data-focus-toggle={openKind && openKind !== 'file' ? 'available' : undefined}>
          {!sideVisible && <button className="icon-button" title="显示侧栏 ⌘⇧L" aria-label="显示侧栏" onClick={() => setSideVisible(true)}><PanelLeft size={17} /></button>}
          {root && (
            <div className="nav-history" aria-label="浏览历史">
              <button className="icon-button" title="后退 ⌘[" aria-label="后退" disabled={navIndex <= 0 || busy} onClick={() => navigateHistory(-1)}><ArrowLeft size={15} /></button>
              <button className="icon-button" title="前进 ⌘]" aria-label="前进" disabled={navIndex < 0 || navIndex >= navHistory.length - 1 || busy} onClick={() => navigateHistory(1)}><ArrowRight size={15} /></button>
            </div>
          )}
          {root && (
            <div className="breadcrumbs-workspace-host">
              <button
                className={'library-picker menu-trigger' + (menu?.type === 'workspace' && menu.anchor === 'topbar' ? ' is-open' : '')}
                title={`切换工作区 (⌘O) · ${root}`}
                aria-label="切换工作区"
                aria-expanded={menu?.type === 'workspace' && menu.anchor === 'topbar'}
                aria-haspopup="listbox"
                disabled={busy}
                onClick={() => toggleWorkspaceMenu('topbar')}
              >
                <WorkspaceBadge path={root} size="sm" />
                <span>{nameOf(root) || root}</span>
                <ChevronDown size={13} />
              </button>
              {menu?.type === 'workspace' && menu.anchor === 'topbar' && (
                <WorkspacePopover
                  anchor="topbar"
                  root={root}
                  recents={recentLibraries}
                  pinned={pinnedWorkspaces}
                  busy={busy}
                  onSelect={path => {
                    if (path === root) setMenu(null)
                    else void pickLibrary(path)
                  }}
                  onOpenOther={() => { setMenu(null); void pickLibrary() }}
                  onTogglePin={togglePinnedWorkspacePath}
                  onRemove={path => void removeRecentWorkspace(path)}
                  onReveal={() => void revealCurrentWorkspace()}
                  onClose={() => setMenu(null)}
                />
              )}
            </div>
          )}
          <nav className="breadcrumbs" aria-label="当前文件路径">
            {pathParts.map((part, index) => {
              const isLast = index === pathParts.length - 1
              const folderPath = pathParts.slice(0, index + 1).join('/')
              return (
                <span className={isLast ? 'current-file' : ''} key={index}>
                  <ChevronRight size={13} />
                  {isLast
                    ? <button className="breadcrumb-file" title="点击重命名当前文件" onClick={renameCurrent}>{displayName(part)}<Pencil size={12} /></button>
                    : <button className="breadcrumb-folder" title={`在侧栏定位 ${folderPath}`} onClick={() => selectBreadcrumbFolder(folderPath)}>{part}</button>}
                </span>
              )
            })}
          </nav>
          <div className="topbar-right">
            {(editableOpen || openKind === 'office') && <button className="content-zoom"
              title="显示大小 · ⌘+ 放大 / ⌘− 缩小 / ⌘0 恢复"
              aria-label={`显示大小 ${textZoom}%，点击恢复默认`} onClick={() => setTextZoom(100)}>{textZoom}%</button>}
            {document && (
              <button
                className={'icon-button' + (splitDocument ? ' is-active' : '')}
                aria-label={splitDocument ? '关闭分屏' : '分屏对照'}
                title={splitDocument ? '关闭分屏' : '分屏对照'}
                onClick={toggleSplit}
              >
                <Columns2 size={16} />
              </button>
            )}
            {document && (
              <button
                className={'icon-button star-btn' + (isCurrentPinned ? ' is-starred' : '')}
                aria-label={isCurrentPinned ? '取消收藏' : '收藏当前文件'}
                title={isCurrentPinned ? '取消收藏' : '收藏到侧栏顶部'}
                onClick={() => togglePin(document.path)}
              >
                <Star size={15} fill={isCurrentPinned ? 'currentColor' : 'none'} />
              </button>
            )}
            {editableOpen && <div className="file-actions">
              <span className={`save-status ${status}`}>{status === 'saved' && <CircleCheck size={13} />}{statusText}</span>
              <button className="icon-button" aria-label="历史版本" title="历史版本" onClick={showHistory}><History size={16} /></button>
            </div>}
          </div>
        </header>

        {root && openTabs.length > 0 && (
          <div className="tab-strip" role="tablist" aria-label="已打开的文件标签页">
            {openTabs.map(tabPath => {
              const isActive = document?.path === tabPath
              const isDirty = isActive && (status === 'waiting' || status === 'saving')
              return (
                <div
                  key={tabPath}
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={0}
                  title={tabPath}
                  className={'tab-item' + (isActive ? ' is-active' : '')}
                  onClick={() => open(tabPath)}
                  onContextMenu={event => {
                    event.preventDefault()
                    setMenu({ type: 'tab', path: tabPath, x: Math.min(event.clientX, window.innerWidth - 180), y: event.clientY })
                  }}
                  onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeTab(tabPath) } }}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(tabPath) } }}
                >
                  <KindIcon kind={documentKind(tabPath)} size={13} />
                  <span className="tab-title">{displayName(tabPath)}</span>
                  {isDirty && <span className="tab-dirty" title="尚未保存" />}
                  <button
                    type="button"
                    className="tab-close"
                    aria-label={`关闭 ${displayName(tabPath)}`}
                    title="关闭标签页 ⌘W"
                    onClick={event => { event.stopPropagation(); closeTab(tabPath) }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
            <button
              type="button"
              className="icon-button tab-add"
              title="一键新建未命名笔记 (.txt) ⌘⇧N"
              aria-label="新建未命名笔记"
              disabled={busy}
              onClick={() => create('note', undefined, 'txt')}
            >
              <Plus size={14} />
            </button>
          </div>
        )}

        {openKind && openKind !== 'file' && <button className="focus-toggle icon-button" type="button"
          aria-label={focusMode ? '退出专注模式' : '进入专注模式'}
          title={focusMode ? '退出专注模式 Esc / ⌘⇧J' : '进入专注模式 ⌘⇧J'}
          onClick={() => changeFocusMode(!focusMode)}>
          {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>}
        {(error || status === 'error') && !modal && <div className="notice" role="alert">
          <span>{error || '未能保存，当前编辑仍在窗口中。'}</span>
          {status === 'error' && <>
            <button disabled={busy} onClick={recoverDraft}>另存草稿</button>
            <button onClick={() => prompt({ type: 'reload' })}>重新打开</button>
          </>}
          {status !== 'error' && <button className="icon-button" onClick={() => setError('')} aria-label="关闭提示"><X size={15} /></button>}
        </div>}

        {initializing ? <div className="center-state">正在打开笔记库…</div> : !root ? (
          <div className="center-state">
            <div className="empty-icon"><FolderOpen size={30} strokeWidth={1.7} /></div>
            <h1>选择笔记库文件夹</h1>
            <p>笔记、表格和附件都会以开放的本地文件形式保存在你选定的目录，随时可备份或用其他工具打开。</p>
            <button className="primary" disabled={busy} onClick={() => void pickLibrary()}><FolderOpen size={16} /> 选择文件夹</button>
            {!desktop && <small>请在 ZNote 桌面应用中打开本地笔记库。</small>}
          </div>
        ) : !document ? (
          <div className="home-launchpad">
            <SeasonAmbient season={resolvedSeason} variant="hero" />
            <div className="home-inner">
              <div className="home-hero">
                <div className="home-hero-title">
                  <div className="home-hero-badge"><BookOpen size={22} strokeWidth={2.1} /></div>
                  <div>
                    <h1>{nameOf(root) || 'ZNote 工作台'}</h1>
                    <p>共 {documents.length} 个文档 · 随时记录想法、整理表格与知识</p>
                  </div>
                </div>
                <button className="secondary" onClick={() => prompt({ type: 'quick', initialQuery: '>' })}>
                  <Terminal size={15} /> 命令面板
                </button>
              </div>

              <div className="home-actions">
                <button className="home-action-card is-primary" disabled={busy} onClick={() => create('note', undefined, 'txt')}>
                  <span className="home-action-icon"><Sparkles size={17} /></span>
                  <strong>一键写笔记</strong>
                  <span>立即创建未命名文本 (.txt)</span>
                </button>
                <button className="home-action-card" disabled={busy} onClick={() => prompt({ type: 'create', kind: 'note' })}>
                  <span className="home-action-icon"><FilePlus2 size={17} /></span>
                  <strong>新建笔记…</strong>
                  <span>默认 .txt，可选 MD / 代码</span>
                </button>
                <button className="home-action-card" disabled={busy} onClick={() => prompt({ type: 'create', kind: 'sheet' })}>
                  <span className="home-action-icon"><FileSpreadsheet size={17} /></span>
                  <strong>新建表格</strong>
                  <span>创建 .xlsx / .csv 计算表</span>
                </button>
                <button className="home-action-card" onClick={() => prompt({ type: 'quick', initialQuery: '' })}>
                  <span className="home-action-icon"><Search size={17} /></span>
                  <strong>快速打开</strong>
                  <span>按文件名或命令秒级跳转</span>
                </button>
              </div>

              {validPinned.length > 0 && (
                <section className="home-section">
                  <div className="home-section-header">
                    <span><Star size={13} style={{ color: 'var(--star)' }} fill="currentColor" /> 已收藏</span>
                  </div>
                  <div className="home-file-grid">
                    {validPinned.slice(0, 6).map(path => (
                      <button key={path} className="home-file-card" onClick={() => open(path)}>
                        <KindIcon kind={documentKind(path)} size={16} />
                        <span className="home-file-meta">
                          <strong>{displayName(path)}</strong>
                          <small>{parentOf(path) || '根目录'}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {validRecents.length > 0 && (
                <section className="home-section">
                  <div className="home-section-header">
                    <span><Clock size={13} /> 最近打开</span>
                  </div>
                  <div className="home-file-grid">
                    {validRecents.slice(0, 6).map(item => (
                      <button key={item.path} className="home-file-card" onClick={() => open(item.path)}>
                        <KindIcon kind={documentKind(item.path)} size={16} />
                        <span className="home-file-meta">
                          <strong>{displayName(item.path)}</strong>
                          <small>{parentOf(item.path) || '根目录'}</small>
                        </span>
                        <span className="home-file-time">{formatRelativeTime(item.openedAt)}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <div className="home-shortcuts">
                <span><kbd>⌘⇧N</kbd> 一键新建</span>
                <span><kbd>⌘P</kbd> 快速打开</span>
                <span><kbd>⌘⇧P</kbd> 命令面板</span>
                <span><kbd>⌘⇧F</kbd> 全文搜索</span>
                <span><kbd>⌘⇧J</kbd> 专注模式</span>
              </div>
            </div>
          </div>
        ) : (
          <div className={splitDocument ? 'split-workspace is-split' : 'split-workspace'} ref={splitWorkspace} style={{ '--content-scale': scale } as CSSProperties}>
            <div className="split-pane" ref={editorHost} style={splitDocument ? { flex: `0 0 ${splitRatio}%`, minWidth: 0 } : undefined}>
              {splitDocument && (
                <div className="split-header">
                  <div className="split-title" title={document.path}>
                    <KindIcon kind={documentKind(document.path)} size={14} />
                    <span>{displayName(document.path)}</span>
                  </div>
                  <div className="split-actions">
                    <button
                      type="button"
                      className={'split-role-btn' + (leftReadOnly ? ' is-readonly' : '')}
                      title={leftReadOnly ? '点击设为左侧可编辑' : '点击设为左侧只读'}
                      onClick={() => togglePaneReadOnly('left')}
                    >
                      {leftReadOnly ? '左侧只读' : '左侧可编辑'}
                    </button>
                  </div>
                </div>
              )}
              <div className="editor-host">
                {renderDocumentView(document, editorId, (write, xlsxDraft) => stage(document, write, xlsxDraft), {
                  readOnly: leftReadOnly,
                  target,
                  onOutline: setHeadings,
                  onPending: pending => { operationPending.current = pending },
                })}
              </div>
            </div>
            {splitDocument && <>
              <div
                className="split-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="调整分屏宽度"
                title="拖拽调整宽度，双击恢复均分"
                onMouseDown={startSplitResize}
                onDoubleClick={() => setSplitRatio(50)}
              />
              <section className="split-pane" aria-label="右侧分屏">
                <div className="split-header">
                  <div className="split-title" title={splitDocument.path}>
                    <KindIcon kind={documentKind(splitDocument.path)} size={14} />
                    <span>{displayName(splitDocument.path)}</span>
                  </div>
                  <div className="split-actions">
                    {(splitStatus === 'waiting' || splitStatus === 'saving')
                      ? <span className="split-badge">保存中…</span>
                      : splitStatus === 'error'
                      ? <span className="split-badge is-error">保存失败</span>
                      : null}
                    <button
                      type="button"
                      className={'split-role-btn' + (rightReadOnly ? ' is-readonly' : '')}
                      title={rightReadOnly ? '点击设为右侧可编辑' : '点击设为右侧只读'}
                      onClick={() => togglePaneReadOnly('right')}
                    >
                      {rightReadOnly ? '右侧只读' : '右侧可编辑'}
                    </button>
                    <button className="icon-button" title="交换左右分屏" aria-label="交换左右分屏" onClick={swapSplit}><ArrowLeftRight size={14} /></button>
                    <button className="icon-button" title="关闭分屏" aria-label="关闭分屏" onClick={() => closeSplit()}><X size={14} /></button>
                  </div>
                </div>
                <div className="editor-host">
                  {renderDocumentView(splitDocument, splitEditorId, (write, xlsxDraft) => stageSplit(splitDocument, write, xlsxDraft), {
                    readOnly: rightReadOnly,
                  })}
                </div>
              </section>
            </>}
          </div>
        )}
      </main>

      {modal?.type === 'theme' && (
        <ThemePicker
          value={theme}
          onChange={setTheme}
          season={season}
          resolvedSeason={resolvedSeason}
          onSeasonChange={setSeason}
          onClose={closeModal}
        />
      )}
      {modal?.type === 'shortcuts' && <ShortcutsDialog onClose={closeModal} />}
      {modal?.type === 'create' && <Dialog title={`新建${names[modal.kind]}`} onClose={closeModal} error={error} onSubmit={event => {
        event.preventDefault()
        if (modal.kind === 'folder') create('folder', input)
        else if (input.trim()) create(modal.kind, input, newFormat)
        else create(modal.kind, undefined, newFormat)
      }}>
        <label className="field">名称<input autoFocus value={input} onChange={event => { setInput(event.target.value); if (status !== 'error') setError('') }} placeholder={modal.kind === 'folder' ? '输入文件夹名称' : `输入${names[modal.kind]}名称（留空则自动命名）`} /></label>
        {modal.kind !== 'folder' && <>
          <div className="format-chips" role="group" aria-label="常用格式快捷选择">
            {quickFormats.map(item => (
              <button
                type="button"
                key={item.format}
                className={'format-chip' + (newFormat === item.format ? ' is-active' : '')}
                onClick={() => setNewFormat(item.format)}
              >
                {item.kind === 'note' ? <FileText size={15} className="kind-note" /> : item.kind === 'sheet' ? <FileSpreadsheet size={15} className="kind-sheet" /> : <FileCode2 size={15} />}
                <span>{item.label}<small>{item.desc}</small></span>
              </button>
            ))}
          </div>
          <label className="field">更多文件格式<select value={newFormat} onChange={event => setNewFormat(event.target.value as NewFileFormat)}>
            <optgroup label="常用"><option value="txt">文本 (.txt，默认)</option><option value="md">Markdown (.md)</option><option value="xlsx">Excel 表格 (.xlsx，推荐)</option></optgroup>
            <optgroup label="数据交换"><option value="csv">逗号分隔表格 (.csv)</option><option value="tsv">制表符分隔表格 (.tsv)</option></optgroup>
            <optgroup label="开发文本">{developerFormats.map(format => <option key={format} value={format}>{format.toUpperCase()} (.{format})</option>)}</optgroup>
          </select></label>
        </>}
        {modal.kind !== 'folder' && <p className="dialog-detail">{newFormat === 'csv' || newFormat === 'tsv' ? '此格式仅保存单张表格数据，不保存格式和公式。' : newFormat === 'xlsx' ? '适合日常表格，可与 Excel 和其他表格软件交换。' : '将按所选格式自动添加文件后缀。'}</p>}
        <p className="dialog-detail">保存到：{destination() || nameOf(root ?? '')}</p>
        <div className="dialog-actions"><button type="button" className="secondary" onClick={closeModal}>取消</button><button disabled={busy || (modal.kind === 'folder' && !input.trim())} className="primary">创建</button></div>
      </Dialog>}
      {modal?.type === 'rename' && <Dialog title="重命名" onClose={closeModal} error={error} onSubmit={event => rename(event, modal.entry)}>
        <label className="field">名称<input autoFocus value={input} onChange={event => { setInput(event.target.value); if (status !== 'error') setError('') }} /></label>
        <div className="dialog-actions"><button type="button" className="secondary" onClick={closeModal}>取消</button><button disabled={busy || !input.trim()} className="primary">保存</button></div>
      </Dialog>}
      {modal?.type === 'trash' && <Dialog title="移到回收站" onClose={closeModal} error={error}>
        <p className="dialog-detail">将「{modal.entry.name}」移到回收站，可以随时恢复。</p>
        <div className="dialog-actions"><button className="secondary" onClick={closeModal}>取消</button><button className="danger" disabled={busy} onClick={() => moveToTrash(modal.entry)}>移到回收站</button></div>
      </Dialog>}
      {modal?.type === 'quick' && (
        <CommandPalette
          initialQuery={modal.initialQuery}
          documents={documents}
          recents={validRecents}
          pinned={validPinned}
          commands={paletteCommands}
          onOpenFile={path => open(path, true)}
          onClose={closeModal}
        />
      )}
      {modal?.type === 'recycle' && <Dialog title="回收站" onClose={closeModal} error={error}>
        <div className="dialog-list">{trash.length ? trash.map(item => <div className="version-row" key={item.id}>
          <span>{item.path}<small>{dateTime.format(item.timestamp)}</small></span>
          <button className="secondary" disabled={busy} onClick={() => void run(async () => {
            const path = await api.restoreTrash(item.id)
            await refresh()
            reveal(path)
            setTrash(await api.listTrash())
            showToast(`已恢复「${nameOf(path)}」`)
          })}>恢复</button>
          <button className="danger-text" disabled={busy} onClick={() => prompt({ type: 'delete-trash', item })}>永久删除</button>
        </div>) : <p className="dialog-detail">回收站为空</p>}</div>
        {trash.length > 0 && <div className="dialog-actions"><button className="danger" disabled={busy} onClick={() => prompt({ type: 'delete-trash', item: null })}>清空回收站</button></div>}
      </Dialog>}
      {modal?.type === 'delete-trash' && <Dialog title={modal.item ? '永久删除' : '清空回收站'} onClose={() => setModal({ type: 'recycle' })} error={error}>
        <p className="dialog-detail">{modal.item ? `永久删除「${modal.item.path}」及其历史版本？` : '永久删除回收站中的所有文件及其历史版本？'}此操作无法撤销。</p>
        <div className="dialog-actions"><button className="secondary" onClick={() => setModal({ type: 'recycle' })}>取消</button><button className="danger" disabled={busy} onClick={() => void run(async () => {
          try { if (modal.item) await api.deleteTrash(modal.item.id); else await api.clearTrash() }
          finally { setTrash(await api.listTrash()) }
          setModal({ type: 'recycle' })
          showToast(modal.item ? '已永久删除' : '已清空回收站')
        })}>确认删除</button></div>
      </Dialog>}
      {modal?.type === 'history' && <Dialog title="历史版本" onClose={closeModal} error={error}>
        <div className="dialog-list">{versions.length ? versions.map(item => <div className="version-row" key={item.id}>
          <span>{dateTime.format(item.timestamp)}</span>
          <button className="secondary" disabled={busy} onClick={() => void run(async () => {
            if (!session.current) return
            await flush()
            const { path, version } = session.current
            await api.restoreHistory(path, item.id, version)
            await load(path, false)
            setModal(null)
            showToast('已恢复选定历史版本')
          }, true)}>恢复版本</button>
        </div>) : <p className="dialog-detail">暂无历史版本</p>}</div>
      </Dialog>}
      {modal?.type === 'reload' && <Dialog title="重新打开文件" onClose={closeModal}>
        <p className="dialog-detail">重新打开会读取磁盘上的版本，当前未保存的编辑会丢失。</p>
        <div className="dialog-actions"><button className="secondary" onClick={closeModal}>继续编辑</button><button className="danger" disabled={busy} onClick={() => void run(async () => {
          if (!session.current) return
          await load(session.current.path, false)
          setModal(null)
        }, true)}>重新打开</button></div>
      </Dialog>}

      {menu?.type === 'tab' && (() => {
        const idx = openTabs.indexOf(menu.path)
        const hasOthers = openTabs.length > 1
        const hasRight = idx >= 0 && idx < openTabs.length - 1
        return (
          <div className="popover tab-popover" role="menu" aria-label="标签页操作" style={{ left: menu.x, top: menu.y }}>
            <button role="menuitem" onClick={() => { setMenu(null); open(menu.path) }}><FileText size={14} /> 在左侧打开</button>
            <button role="menuitem" onClick={() => { setMenu(null); openSplit(menu.path) }}><Columns2 size={14} /> 在右侧分屏打开</button>
            <hr />
            <button role="menuitem" onClick={() => { setMenu(null); closeTab(menu.path) }}>关闭本标签页</button>
            <button role="menuitem" disabled={!hasOthers} onClick={() => { setMenu(null); closeOtherTabs(menu.path) }}>关闭其他标签页</button>
            <button role="menuitem" disabled={!hasRight} onClick={() => { setMenu(null); closeTabsToRight(menu.path) }}>关闭右侧标签页</button>
            <hr />
            <button role="menuitem" onClick={() => { setMenu(null); closeAllTabs() }}>关闭全部标签页</button>
          </div>
        )
      })()}

      {toasts.length > 0 && (
        <div className="toast-container" role="status" aria-live="polite">
          {toasts.map(item => (
            <div className="toast" key={item.id}>
              <span>{item.message}</span>
              {item.actionLabel && item.onAction && (
                <button type="button" className="toast-action" onClick={() => { dismissToast(item.id); item.onAction?.() }}>
                  {item.actionLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
