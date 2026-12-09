import { useMemo, useState, type ReactNode } from 'react'
import { Search, Star, Terminal } from 'lucide-react'
import { displayName, type Entry } from './api'
import { Dialog, KindIcon } from './ui'
import { nextListIndex } from './listNavigation'
import { formatRelativeTime, type RecentFile } from './workspaceState'

export interface PaletteCommand {
  id: string
  label: string
  detail?: string
  shortcut?: string
  icon: ReactNode
  disabled?: boolean
  run: () => void
}

type Props = {
  initialQuery?: string
  documents: Entry[]
  recents: RecentFile[]
  pinned: string[]
  commands: PaletteCommand[]
  onOpenFile: (path: string) => void
  onClose: () => void
}

function matchesTokens(text: string, tokens: string[]) {
  const lower = text.toLowerCase()
  return tokens.every(token => lower.includes(token))
}

export default function CommandPalette({ initialQuery = '', documents, recents, pinned, commands, onOpenFile, onClose }: Props) {
  const [query, setQuery] = useState(initialQuery)
  const [index, setIndex] = useState(0)

  const commandMode = query.trimStart().startsWith('>')
  const rawQuery = commandMode ? query.trimStart().slice(1).trim() : query.trim()
  const tokens = useMemo(() => rawQuery.toLowerCase().split(/\s+/).filter(Boolean), [rawQuery])
  const pinnedSet = useMemo(() => new Set(pinned), [pinned])
  const recentMap = useMemo(() => new Map(recents.map(item => [item.path, item.openedAt])), [recents])

  const matchedCommands = useMemo(() => {
    if (!commandMode) return []
    const enabled = commands.filter(cmd => !cmd.disabled)
    if (!tokens.length) return enabled
    return enabled.filter(cmd => matchesTokens(`${cmd.label} ${cmd.detail ?? ''}`, tokens))
  }, [commandMode, commands, tokens])

  const matchedFiles = useMemo(() => {
    if (commandMode) return []
    if (!tokens.length) {
      const byPath = new Map(documents.map(doc => [doc.path, doc]))
      const ordered: { entry: Entry; section: 'recent' | 'pinned' | 'all' }[] = []
      const seen = new Set<string>()
      for (const recent of recents.slice(0, 6)) {
        const entry = byPath.get(recent.path)
        if (entry && !seen.has(entry.path)) {
          seen.add(entry.path)
          ordered.push({ entry, section: 'recent' })
        }
      }
      for (const path of pinned) {
        const entry = byPath.get(path)
        if (entry && !seen.has(entry.path)) {
          seen.add(entry.path)
          ordered.push({ entry, section: 'pinned' })
        }
      }
      for (const entry of documents) {
        if (ordered.length >= 36) break
        if (!seen.has(entry.path)) {
          seen.add(entry.path)
          ordered.push({ entry, section: 'all' })
        }
      }
      return ordered
    }
    const scored = documents
      .filter(entry => matchesTokens(entry.path, tokens))
      .map(entry => {
        const name = displayName(entry.path).toLowerCase()
        let score = 0
        if (name.startsWith(tokens[0])) score += 30
        else if (name.includes(tokens[0])) score += 15
        if (pinnedSet.has(entry.path)) score += 6
        if (recentMap.has(entry.path)) score += 4
        return { entry, score }
      })
      .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path, 'zh-CN'))
      .slice(0, 36)
    return scored.map(({ entry }) => ({ entry, section: 'all' as const }))
  }, [commandMode, documents, recents, pinned, pinnedSet, recentMap, tokens])

  const totalCount = commandMode ? matchedCommands.length : matchedFiles.length
  const safeIndex = totalCount ? Math.min(index, totalCount - 1) : 0

  const focusItem = (id: string) => window.document.getElementById(id)?.scrollIntoView({ block: 'nearest' })

  function submitActive() {
    if (commandMode) {
      const cmd = matchedCommands[safeIndex]
      if (cmd) {
        onClose()
        cmd.run()
      }
    } else {
      const item = matchedFiles[safeIndex]
      if (item) onOpenFile(item.entry.path)
    }
  }

  let lastSection = ''

  return (
    <Dialog title={commandMode ? '命令面板' : '快速打开'} onClose={onClose} onSubmit={event => { event.preventDefault(); submitActive() }}>
      <div className="palette-search">
        {commandMode ? <Terminal size={16} /> : <Search size={16} />}
        <input
          aria-label={commandMode ? '搜索命令' : '按文件名搜索，输入 > 切换命令面板'}
          autoFocus
          placeholder="输入文件名快速跳转，或输入 > 执行命令…"
          value={query}
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls="palette-results"
          aria-activedescendant={totalCount ? `palette-item-${safeIndex}` : undefined}
          onChange={event => { setQuery(event.target.value); setIndex(0) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            const next = nextListIndex(event.key, totalCount, safeIndex)
            if (next !== null) {
              event.preventDefault()
              setIndex(next)
              focusItem(`palette-item-${next}`)
            }
          }}
        />
        <button
          type="button"
          className="palette-mode-pill"
          title={commandMode ? '切换到文件搜索' : '切换到命令面板'}
          onClick={() => { setQuery(commandMode ? '' : '>'); setIndex(0) }}
        >
          {commandMode ? '命令模式' : '输入 > 命令'}
        </button>
      </div>

      <div className="dialog-list" id="palette-results" role="listbox" aria-label={commandMode ? '命令列表' : '文件列表'}>
        {commandMode ? (
          matchedCommands.length ? matchedCommands.map((cmd, itemIndex) => (
            <button
              type="button"
              className="palette-row"
              key={cmd.id}
              id={`palette-item-${itemIndex}`}
              role="option"
              aria-selected={itemIndex === safeIndex}
              onClick={() => { onClose(); cmd.run() }}
            >
              {cmd.icon}
              <span>
                <strong>{cmd.label}</strong>
                {cmd.detail && <small>{cmd.detail}</small>}
              </span>
              {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
            </button>
          )) : <p className="dialog-detail">没有匹配的命令</p>
        ) : matchedFiles.length ? matchedFiles.map(({ entry, section }, itemIndex) => {
          const showHeading = !tokens.length && section !== lastSection
          if (showHeading) lastSection = section
          const headingLabel = section === 'recent' ? '最近打开' : section === 'pinned' ? '已收藏' : '全部文件'
          const openedAt = recentMap.get(entry.path)
          return (
            <div key={entry.path}>
              {showHeading && <div className="palette-section-title">{headingLabel}</div>}
              <button
                type="button"
                className="palette-row"
                id={`palette-item-${itemIndex}`}
                role="option"
                aria-selected={itemIndex === safeIndex}
                onClick={() => onOpenFile(entry.path)}
              >
                <KindIcon kind={entry.kind} />
                <span>
                  <strong>{displayName(entry.path)}</strong>
                  <small>{entry.path}</small>
                </span>
                {pinnedSet.has(entry.path) && <Star size={13} style={{ color: 'var(--star)' }} fill="currentColor" />}
                {openedAt && <span className="home-file-time">{formatRelativeTime(openedAt)}</span>}
              </button>
            </div>
          )
        }) : <p className="dialog-detail">没有匹配的文件</p>}
      </div>

      <div className="quick-keys">
        <kbd>↑ ↓</kbd> 选择
        <kbd>↵</kbd> {commandMode ? '执行' : '打开'}
        <kbd>&gt;</kbd> 命令
        <kbd>Esc</kbd> 关闭
      </div>
    </Dialog>
  )
}
