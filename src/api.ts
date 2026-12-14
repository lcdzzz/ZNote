import { invoke, isTauri } from '@tauri-apps/api/core'

export type NewEntryKind = 'folder' | 'note' | 'sheet'
export const developerFormats = ['sql', 'json', 'yaml', 'yml', 'xml', 'properties', 'log',
  'java', 'js', 'jsx', 'ts', 'tsx', 'py', 'sh', 'bash', 'zsh'] as const
export type NewFileFormat = 'md' | 'txt' | 'xlsx' | 'csv' | 'tsv' | typeof developerFormats[number]
export type Kind = NewEntryKind | 'text' | 'pdf' | 'image' | 'office' | 'file'
export interface Entry {
  path: string
  name: string
  kind: Kind
  children: Entry[]
}
export type SearchLocation =
  | { kind: 'text' }
  | { kind: 'sheet'; sheet: number; row: number; col: number }
  | { kind: 'pdf'; page: number }
  | { kind: 'office'; section: number }
export interface SearchHit { path: string; name: string; snippet: string; content?: boolean; location?: SearchLocation }
export interface SearchTarget { query: string; location: SearchLocation }
export interface TrashItem { id: string; path: string; timestamp: number }
export interface HistoryItem { id: string; timestamp: number }

export function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(text)
}

export function fromBase64(data: string) {
  return Uint8Array.from(atob(data), character => character.charCodeAt(0))
}

export function parentOf(path: string) {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

export function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function displayName(path: string) {
  return nameOf(path)
}

export function documentKind(path: string): Exclude<Kind, 'folder'> {
  const ext = /\.([^.]+)$/.exec(nameOf(path))?.[1].toLowerCase()
  if (ext === 'txt' || developerFormats.some(format => format === ext)) return 'text'
  if (/\.(csv|tsv|xlsx|xls|xlsm|xlsb|ods)$/i.test(path)) return 'sheet'
  if (/\.(md|markdown)$/i.test(path)) return 'note'
  if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(path)) return 'image'
  if (/\.(docx?|pptx?)$/i.test(path)) return 'office'
  return ext === 'pdf' ? 'pdf' : 'file'
}

export function toRelativeLink(from: string, to: string) {
  const folder = parentOf(from).split('/').filter(Boolean)
  const destination = to.split('/')
  while (folder.length && folder[0] === destination[0]) {
    folder.shift()
    destination.shift()
  }
  return [
    ...folder.map(() => '..'),
    ...destination.map(part => encodeURIComponent(part).replace(/[()]/g, char => char === '(' ? '%28' : '%29')),
  ].join('/')
}

export function explain(error: unknown) {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '操作失败，请重试。'
}

export const desktop = isTauri()

export const api = {
  current: () => invoke<string | null>('current_library'),
  select: () => invoke<string | null>('select_library'),
  recentLibraries: () => invoke<string[]>('recent_libraries'),
  switchLibrary: (path: string) => invoke<string>('switch_library', { path }),
  removeRecentLibrary: (path: string) => invoke<string[]>('remove_recent_library', { path }),
  revealLibrary: () => invoke<void>('reveal_library'),
  officeSearchData: (path: string) => invoke<string | null>('read_office_search', { path }),
  entries: () => invoke<Entry[]>('list_entries'),
  create: (parent: string, name: string, kind: NewEntryKind | NewFileFormat, bytes: Uint8Array = new Uint8Array()) =>
    invoke<string>('create_entry', { parent, name, kind, data: toBase64(bytes) }),
  createDraft: (parent: string, name: string, bytes: Uint8Array) =>
    invoke<string>('create_entry', { parent, name, kind: 'draft', data: toBase64(bytes) }),
  createUntitled: (parent: string, format: NewFileFormat = 'txt', bytes?: Uint8Array) =>
    invoke<string>('create_untitled', { parent, format, data: bytes ? toBase64(bytes) : undefined }),
  async read(path: string) {
    const { data, version, text } = await invoke<{ data: string; version: string; text?: string }>('read_document', { path })
    return { bytes: fromBase64(data), version, text }
  },
  save: (path: string, bytes: Uint8Array, expected: string) =>
    invoke<string>('save_document', { path, data: toBase64(bytes), expected }),
  search: (query: string) => invoke<SearchHit[]>('search_library', { query }),
  rename: (path: string, name: string) => invoke<string>('rename_entry', { path, name }),
  move: (path: string, parent: string) => invoke<string>('move_entry', { path, parent }),
  trash: (path: string) => invoke<void>('trash_entry', { path }),
  listTrash: () => invoke<TrashItem[]>('list_trash'),
  restoreTrash: (id: string) => invoke<string>('restore_trash', { id }),
  deleteTrash: (id: string) => invoke<void>('delete_trash', { id }),
  clearTrash: () => invoke<void>('clear_trash'),
  openSystemEntry: (path: string, reveal: boolean) => invoke<void>('open_system_entry', { path, reveal }),
  quickLook: (path: string) => invoke<void>('quick_look_entry', { path }),
  history: (path: string) => invoke<HistoryItem[]>('list_history', { path }),
  restoreHistory: (path: string, id: string, expected: string) =>
    invoke<void>('restore_history', { path, id, expected }),
  async attachment(path: string, file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    return invoke<string>('store_attachment', { path, name: file.name || '截图.png', data: toBase64(bytes) })
  },
  async image(path: string, link: string) {
    const { mime, data } = await invoke<{ mime: string; data: string }>('read_image', { path, link })
    return `data:${mime};base64,${data}`
  },
  openExternal: (url: string) => invoke<void>('open_external_link', { url }),
  openLink: (path: string, link: string) => invoke<string | null>('open_document_link', { path, link }),
}

export class DocumentSession {
  private revision = 0
  private saved = 0
  private write?: () => Uint8Array | Promise<Uint8Array>
  private xlsxDraft?: () => Promise<Uint8Array>
  private pending?: Promise<void>

  constructor(
    readonly path: string,
    readonly bytes: Uint8Array,
    public version: string,
    readonly text?: string,
  ) {}

  get dirty() {
    return this.saved < this.revision
  }

  stage(write: () => Uint8Array | Promise<Uint8Array>, xlsxDraft?: () => Promise<Uint8Array>) {
    this.write = write
    this.xlsxDraft = xlsxDraft
    this.revision += 1
  }

  async draft() {
    const originalSuffix = nameOf(this.path).slice(nameOf(this.path).lastIndexOf('.'))
    try {
      return { bytes: await (this.write?.() ?? this.bytes), suffix: originalSuffix }
    } catch (error) {
      if (!this.xlsxDraft) throw error
      return { bytes: await this.xlsxDraft(), suffix: '.xlsx' }
    }
  }

  flush() {
    this.pending ??= this.persist().finally(() => { this.pending = undefined })
    return this.pending
  }

  private async persist() {
    while (this.write && this.dirty) {
      const revision = this.revision
      this.version = await api.save(this.path, await this.write(), this.version)
      this.saved = revision
    }
  }
}
