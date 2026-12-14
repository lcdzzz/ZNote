import { Check, ChevronsUpDown, ExternalLink, FolderPlus, Search, Star, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { nameOf } from './api'

const PINNED_WORKSPACES_KEY = 'znote.pinnedWorkspaces'

export function loadPinnedWorkspaces(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_WORKSPACES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function savePinnedWorkspaces(paths: string[]) {
  try {
    localStorage.setItem(PINNED_WORKSPACES_KEY, JSON.stringify(paths))
  } catch { /* Ignore storage quota or privacy mode errors. */ }
}

export function workspaceTone(path: string): number {
  let hash = 0
  for (let i = 0; i < path.length; i++) hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0
  return Math.abs(hash) % 8
}

export function workspaceInitial(path: string): string {
  const label = (nameOf(path) || path).trim()
  const first = Array.from(label)[0] ?? 'W'
  return first.toUpperCase()
}

export function formatWorkspacePath(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
}

export function formatWorkspaceParent(path: string): string {
  const shortened = formatWorkspacePath(path)
  const index = shortened.lastIndexOf('/')
  if (index <= 0) return shortened
  return shortened.slice(0, index)
}

export function WorkspaceBadge({ path, size = 'md' }: { path: string; size?: 'sm' | 'md' }) {
  return (
    <span className={`workspace-badge workspace-badge-${size}`} data-tone={workspaceTone(path)} aria-hidden="true">
      {workspaceInitial(path)}
    </span>
  )
}

export function WorkspaceTrigger({
  root,
  open,
  busy,
  onToggle,
}: {
  root: string
  open: boolean
  busy: boolean
  onToggle: () => void
}) {
  const title = nameOf(root) || root
  const parent = formatWorkspaceParent(root)
  return (
    <button
      type="button"
      className={'workspace-trigger menu-trigger' + (open ? ' is-open' : '')}
      disabled={busy}
      aria-expanded={open}
      aria-haspopup="listbox"
      aria-label={`当前工作区：${title}，点击切换工作区`}
      title={`切换工作区 (⌘O)\n${root}`}
      onClick={onToggle}
    >
      <WorkspaceBadge path={root} size="md" />
      <span className="workspace-trigger-meta">
        <strong>{title}</strong>
        <small>{parent}</small>
      </span>
      <span className="workspace-trigger-right">
        <kbd>⌘O</kbd>
        <ChevronsUpDown size={14} />
      </span>
    </button>
  )
}

export function WorkspacePopover({
  anchor,
  root,
  recents,
  pinned,
  busy,
  onSelect,
  onOpenOther,
  onTogglePin,
  onRemove,
  onReveal,
  onClose,
}: {
  anchor: 'sidebar' | 'topbar'
  root: string
  recents: string[]
  pinned: string[]
  busy: boolean
  onSelect: (path: string) => void
  onOpenOther: () => void
  onTogglePin: (path: string) => void
  onRemove: (path: string) => void
  onReveal: () => void
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const allPaths = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    const add = (p: string) => {
      if (!p || seen.has(p)) return
      seen.add(p)
      list.push(p)
    }
    for (const p of pinned) {
      if (p === root || recents.includes(p)) add(p)
    }
    add(root)
    for (const p of recents) add(p)
    return list
  }, [root, recents, pinned])

  const pinnedSet = useMemo(() => new Set(pinned), [pinned])

  const filtered = useMemo(() => {
    const keyword = filter.trim().toLowerCase()
    const match = (p: string) => {
      if (!keyword) return true
      const name = (nameOf(p) || p).toLowerCase()
      return name.includes(keyword) || formatWorkspacePath(p).toLowerCase().includes(keyword)
    }
    const pinnedList = allPaths.filter(p => pinnedSet.has(p) && match(p))
    const recentList = allPaths.filter(p => !pinnedSet.has(p) && match(p))
    return { pinnedList, recentList, flat: [...pinnedList, ...recentList] }
  }, [allPaths, pinnedSet, filter])

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    setActiveIndex(current => {
      if (!filtered.flat.length) return 0
      if (current < filtered.flat.length) return current
      return 0
    })
  }, [filtered.flat.length])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        const idx = Number(event.key) - 1
        const chosen = filtered.flat[idx]
        if (chosen) {
          event.preventDefault()
          event.stopPropagation()
          onSelect(chosen)
        }
        return
      }
      if (event.key === 'ArrowDown' && filtered.flat.length) {
        event.preventDefault()
        setActiveIndex(i => (i + 1) % filtered.flat.length)
      } else if (event.key === 'ArrowUp' && filtered.flat.length) {
        event.preventDefault()
        setActiveIndex(i => (i - 1 + filtered.flat.length) % filtered.flat.length)
      } else if (event.key === 'Enter' && filtered.flat.length) {
        event.preventDefault()
        const chosen = filtered.flat[Math.min(activeIndex, filtered.flat.length - 1)]
        if (chosen) onSelect(chosen)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [filtered.flat, activeIndex, onSelect, onClose])

  const renderItem = (path: string, flatIndex: number) => {
    const isCurrent = path === root
    const isPinned = pinnedSet.has(path)
    const isHighlighted = flatIndex === Math.min(activeIndex, filtered.flat.length - 1)
    const shortcutNum = flatIndex < 9 ? flatIndex + 1 : null
    return (
      <div
        key={path}
        role="option"
        aria-selected={isCurrent}
        className={'workspace-item' + (isCurrent ? ' is-current' : '') + (isHighlighted ? ' is-highlighted' : '')}
        onMouseEnter={() => setActiveIndex(flatIndex)}
      >
        <button
          type="button"
          className="workspace-item-main"
          disabled={busy}
          title={path}
          onClick={() => onSelect(path)}
        >
          <WorkspaceBadge path={path} size="md" />
          <span className="workspace-item-info">
            <span className="workspace-item-name">
              <strong>{nameOf(path) || path}</strong>
              {isCurrent && <span className="workspace-current-pill">当前</span>}
            </span>
            <small>{formatWorkspacePath(path)}</small>
          </span>
        </button>
        <div className="workspace-item-actions">
          {isCurrent ? (
            <span className="workspace-check" aria-label="当前工作区"><Check size={14} /></span>
          ) : (
            shortcutNum !== null && <kbd className="workspace-shortcut">⌘{shortcutNum}</kbd>
          )}
          <button
            type="button"
            className={'icon-button workspace-action' + (isPinned ? ' is-pinned' : '')}
            title={isPinned ? '取消置顶' : '置顶为常用工作区'}
            aria-label={isPinned ? '取消置顶' : '置顶为常用工作区'}
            onClick={event => {
              event.stopPropagation()
              onTogglePin(path)
            }}
          >
            <Star size={13} fill={isPinned ? 'currentColor' : 'none'} />
          </button>
          {!isCurrent && (
            <button
              type="button"
              className="icon-button workspace-action"
              title="从最近列表移除"
              aria-label={`移除 ${nameOf(path) || path}`}
              onClick={event => {
                event.stopPropagation()
                onRemove(path)
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
    )
  }

  let runningIndex = 0

  return (
    <div
      ref={panelRef}
      className={`popover workspace-popover workspace-popover-${anchor}`}
      role="dialog"
      aria-label="切换工作区"
    >
      <div className="workspace-search">
        <Search size={14} />
        <input
          ref={inputRef}
          type="text"
          value={filter}
          placeholder="搜索工作区名称或路径…"
          aria-label="搜索工作区"
          onChange={event => {
            setFilter(event.target.value)
            setActiveIndex(0)
          }}
        />
        {filter && (
          <button type="button" className="icon-button" aria-label="清空筛选" onClick={() => setFilter('')}>
            <X size={12} />
          </button>
        )}
      </div>

      <div className="workspace-list" role="listbox" aria-label="工作区列表">
        {filtered.pinnedList.length > 0 && (
          <div className="workspace-group">
            <div className="workspace-group-label"><Star size={11} fill="currentColor" /> 常用工作区</div>
            {filtered.pinnedList.map(path => renderItem(path, runningIndex++))}
          </div>
        )}
        {filtered.recentList.length > 0 && (
          <div className="workspace-group">
            {filtered.pinnedList.length > 0 && <div className="workspace-group-label">最近打开</div>}
            {filtered.recentList.map(path => renderItem(path, runningIndex++))}
          </div>
        )}
        {filtered.flat.length === 0 && (
          <p className="workspace-empty">没有匹配的工作区</p>
        )}
      </div>

      <div className="workspace-footer">
        <button type="button" className="workspace-footer-btn is-primary" disabled={busy} onClick={onOpenOther}>
          <FolderPlus size={14} /> 打开其他文件夹…
        </button>
        <button type="button" className="workspace-footer-btn" disabled={busy} title="在 Finder 中打开当前工作区" onClick={onReveal}>
          <ExternalLink size={14} /> Finder
        </button>
      </div>
    </div>
  )
}
