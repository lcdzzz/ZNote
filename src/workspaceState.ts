const statePrefix = 'znote.workspace.v1:'
const maxRecents = 12
const maxTabs = 12

export interface RecentFile {
  path: string
  openedAt: number
}

export interface WorkspaceState {
  tabs: string[]
  activePath: string | null
  recents: RecentFile[]
  pinned: string[]
}

const emptyState: WorkspaceState = {
  tabs: [],
  activePath: null,
  recents: [],
  pinned: [],
}

function storageKey(root: string) {
  return `${statePrefix}${root}`
}

export function loadWorkspaceState(root: string): WorkspaceState {
  try {
    const raw = window.localStorage.getItem(storageKey(root))
    if (!raw) return { ...emptyState, tabs: [], recents: [], pinned: [] }
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.filter((item): item is string => typeof item === 'string').slice(0, maxTabs)
      : []
    const activePath = typeof parsed.activePath === 'string' ? parsed.activePath : null
    const recents = Array.isArray(parsed.recents)
      ? parsed.recents
          .filter((item): item is RecentFile => !!item && typeof item.path === 'string' && typeof item.openedAt === 'number')
          .slice(0, maxRecents)
      : []
    const pinned = Array.isArray(parsed.pinned)
      ? parsed.pinned.filter((item): item is string => typeof item === 'string')
      : []
    return { tabs, activePath, recents, pinned }
  } catch {
    return { ...emptyState, tabs: [], recents: [], pinned: [] }
  }
}

export function saveWorkspaceState(root: string, state: WorkspaceState) {
  try {
    window.localStorage.setItem(storageKey(root), JSON.stringify({
      tabs: state.tabs.slice(0, maxTabs),
      activePath: state.activePath,
      recents: state.recents.slice(0, maxRecents),
      pinned: state.pinned,
    }))
  } catch {
    // Persistence is best-effort.
  }
}

export function recordOpenTab(tabs: string[], path: string): string[] {
  if (tabs.includes(path)) return tabs
  const next = [...tabs, path]
  return next.length > maxTabs ? next.slice(next.length - maxTabs) : next
}

export function recordRecentFile(recents: RecentFile[], path: string, now = Date.now()): RecentFile[] {
  const filtered = recents.filter(item => item.path !== path)
  return [{ path, openedAt: now }, ...filtered].slice(0, maxRecents)
}

export function togglePinnedFile(pinned: string[], path: string): string[] {
  return pinned.includes(path) ? pinned.filter(item => item !== path) : [path, ...pinned]
}

const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder + '/')

export function remapPath(path: string, oldPrefix: string, newPrefix: string) {
  return isInside(path, oldPrefix) ? newPrefix + path.slice(oldPrefix.length) : path
}

export function pruneMissingPaths(paths: string[], validSet: Set<string>) {
  return paths.filter(path => validSet.has(path))
}

export function formatRelativeTime(timestamp: number, now = Date.now()) {
  const diff = Math.max(0, now - timestamp)
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} 天前`
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(timestamp)
}
