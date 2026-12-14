export interface ScrollPosition {
  top: number
  left: number
}

export interface TextViewState extends ScrollPosition {
  anchor: number
  head: number
}

export interface NoteViewState {
  source?: boolean
  visual?: ScrollPosition
  sourceScroll?: ScrollPosition
  sourceCaret?: number
}

export interface SheetViewState extends ScrollPosition {
  sheetId?: number
  row?: number
  col?: number
}

const MAX_ENTRIES = 200

function createStore<T>() {
  const map = new Map<string, T>()
  return {
    get(key: string): T | undefined {
      return map.get(key)
    },
    set(key: string, value: T) {
      if (map.has(key)) map.delete(key)
      map.set(key, value)
      if (map.size > MAX_ENTRIES) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
      }
    },
  }
}

export const textViewMemory = createStore<TextViewState>()
export const noteViewMemory = createStore<NoteViewState>()
export const sheetViewMemory = createStore<SheetViewState>()
export const officeViewMemory = createStore<ScrollPosition>()
