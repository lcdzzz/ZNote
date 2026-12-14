import {
  ArrowDownAZ, Columns2, Minus, Plus,
  Redo2, Rows2, Search, Undo2,
} from 'lucide-react'
import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent,
} from 'react'
import { displayName, explain, type SearchTarget } from './api'
import FindBar from './FindBar'
import { sheetViewMemory } from './scrollMemory'
import { useFindShortcut } from './documentFind'
import { literalPattern } from './textSearch'
import { findSheetCells } from './sheetSearch'
import type { CellEdits } from './alternateWorkbook'
import { getVisibleGrid, GUTTER_WIDTH, HEADER_HEIGHT, ROW_HEIGHT } from './gridGeometry'
import {
  changeWorksheetAxis, columnName, displayCell, editCell, readCell, readWorkbook, recalculate, sortWorksheetRows,
  writeWorkbook, type CellValue, type Workbook, type Worksheet,
} from './workbook'

type Coord = { row: number; col: number }
type Mutation = { undo: () => void | Promise<void>; redo: () => void | Promise<void> }
type OpenSheet = {
  book: Workbook
  serialize: (book: Workbook) => Uint8Array | Promise<Uint8Array>
  labels?: Map<string, string>
}
type Props = {
  scale: number
  readOnly?: boolean
  target?: SearchTarget
  path: string
  bytes: Uint8Array
  text?: string
  onChange: (write: () => Promise<Uint8Array>, xlsxDraft?: () => Promise<Uint8Array>) => void
  onError: (error: unknown) => void
  onPending: (pending: boolean) => void
}

const MAX_ROWS = 1_048_576
const MAX_COLS = 16_384
const DEFAULT_CELL_WIDTH = 118
const ADDRESS = { row: 1, col: 1 }

export default function SheetEditor({ scale, readOnly, target, path, bytes, text, onChange, onError, onPending }: Props) {
  const legacy = /\.(xls|xlsb|xlsm|ods)$/i.exec(path)?.[1].toLowerCase() as 'xls' | 'xlsb' | 'xlsm' | 'ods' | undefined
  const delimited = /\.(csv|tsv)$/i.exec(path)?.[1].toLowerCase()
  const [book, setBook] = useState<Workbook>()
  const currentBook = useRef<Workbook | undefined>(undefined)
  const serialize = useRef<(book: Workbook) => Uint8Array | Promise<Uint8Array>>(writeWorkbook)
  const edits = useRef<CellEdits>(new Map())
  const sheetLabels = useRef<Map<string, string>>(new Map())
  const [sheetId, setSheetId] = useState<number>()
  const [error, setError] = useState('')
  const [active, setActive] = useState<Coord>(ADDRESS)
  const [anchor, setAnchor] = useState<Coord>(ADDRESS)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [bar, setBar] = useState('')
  const [busy, setBusy] = useState(false)
  const [viewport, setViewport] = useState({ top: 0, left: 0, width: 1000, height: 640 })
  const scrollFrame = useRef<number | null>(null)
  const revealActive = useRef<false | 'nearest' | 'center'>(false)
  const restoredScroll = useRef(false)
  const cancelBarBlur = useRef(false)
  const [gridRevision, redraw] = useState(0)
  const findInput = useRef<HTMLInputElement>(null)
  const [find, setFind] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [matchIndex, setMatchIndex] = useState(0)
  const matches = useMemo(() => book && find && query ? findSheetCells(book, query) : [], [book, find, query, gridRevision])
  const matchPosition = Math.min(matchIndex, Math.max(0, matches.length - 1))
  const activeMatch = matches[matchPosition]
  const grid = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const pointerDown = useRef(false)
  const editingRef = useRef(false)
  const doing = useRef(false)
  const history = useRef<{ past: Mutation[]; future: Mutation[] }>({ past: [], future: [] })
  const sheet = book?.getWorksheet(sheetId ?? book.worksheets[0].id) ?? book?.worksheets[0]

  const dataSize = useMemo(() => ({ rows: sheet?.rowCount ?? 0, columns: sheet?.columnCount ?? 0 }), [sheet, gridRevision])
  const rowCount = Math.min(MAX_ROWS, Math.max(120, dataSize.rows + 32, active.row + 32,
    Math.ceil((viewport.top + viewport.height) / ROW_HEIGHT) + 48))
  const columnCount = Math.min(MAX_COLS, Math.max(24, dataSize.columns + 4, active.col + 4,
    Math.ceil((viewport.left + viewport.width) / 42) + 6))
  const offsets = [0]
  for (let index = 0; index < columnCount; index += 1) {
    const width = sheet?.columns?.[index]?.width
    offsets.push(offsets[index] + (width ? Math.max(42, Math.round(width * 8.4)) : DEFAULT_CELL_WIDTH))
  }

  function measureGrid() {
    const container = grid.current
    if (!container) return
    const next = { top: container.scrollTop, left: container.scrollLeft, width: container.clientWidth, height: container.clientHeight }
    setViewport(previous => previous.top === next.top && previous.left === next.left
      && previous.width === next.width && previous.height === next.height ? previous : next)
  }

  function scrollToCell(cell: Coord, center = false) {
    const container = grid.current
    if (!container) return
    const row = (cell.row - 1) * ROW_HEIGHT
    const col = offsets[cell.col - 1]
    const columnWidth = offsets[cell.col] - col
    const height = container.clientHeight - HEADER_HEIGHT
    const width = container.clientWidth - GUTTER_WIDTH
    if (center) {
      container.scrollTop = Math.max(0, row - (height - ROW_HEIGHT) / 2)
      container.scrollLeft = Math.max(0, col - (width - columnWidth) / 2)
      return
    }
    if (row < container.scrollTop) container.scrollTop = row
    else if (row + ROW_HEIGHT > container.scrollTop + height) container.scrollTop = row + ROW_HEIGHT - height
    if (col < container.scrollLeft) container.scrollLeft = col
    else if (col + columnWidth > container.scrollLeft + width) container.scrollLeft = col + columnWidth - width
  }

  const loaded = !!book
  useLayoutEffect(() => {
    const container = grid.current
    if (!loaded || !container) return
    measureGrid()
    const resize = new ResizeObserver(measureGrid)
    resize.observe(container)
    const saved = !target && !restoredScroll.current ? sheetViewMemory.get(path) : undefined
    const focus = requestAnimationFrame(() => {
      if (saved && grid.current) {
        restoredScroll.current = true
        grid.current.scrollTop = saved.top
        grid.current.scrollLeft = saved.left
        measureGrid()
      }
      container.focus({ preventScroll: true })
    })
    return () => {
      resize.disconnect()
      cancelAnimationFrame(focus)
      if (scrollFrame.current !== null) {
        cancelAnimationFrame(scrollFrame.current)
        scrollFrame.current = null
      }
    }
  }, [loaded])

  useLayoutEffect(() => {
    const mode = revealActive.current
    if (!mode) return
    revealActive.current = false
    scrollToCell(active, mode === 'center')
    measureGrid()
  }, [active, sheetId])

  useLayoutEffect(() => {
    if (!grid.current) return
    scrollToCell(active)
    measureGrid()
  }, [scale])

  useEffect(() => {
    let cancelled = false
    async function loadWorkbook(): Promise<OpenSheet> {
      if (legacy) {
        const { openLegacyWorkbook } = await import('./alternateWorkbook')
        const file = openLegacyWorkbook(bytes, legacy)
        return { book: file.book, serialize: book => file.serialize(book, edits.current), labels: file.labels }
      }
      if (delimited) {
        const { openDelimited } = await import('./alternateWorkbook')
        return openDelimited(text ?? '', delimited === 'tsv' ? '\t' : ',')
      }
      return { book: await readWorkbook(bytes), serialize: writeWorkbook }
    }
    void loadWorkbook().then(file => {
      if (cancelled) return
      recalculate(file.book)
      serialize.current = file.serialize
      sheetLabels.current = file.labels ?? new Map()
      currentBook.current = file.book
      const saved = !target ? sheetViewMemory.get(path) : undefined
      if (saved) {
        if (saved.sheetId !== undefined && file.book.worksheets.some(item => item.id === saved.sheetId)) {
          setSheetId(saved.sheetId)
        }
        if (saved.row !== undefined && saved.col !== undefined) {
          const pos = { row: saved.row, col: saved.col }
          setActive(pos)
          setAnchor(pos)
        }
      }
      setBook(file.book)
    }).catch(error => { if (!cancelled) setError(explain(error)) })
    return () => { cancelled = true }
  }, [bytes, text, legacy, delimited])

  useEffect(() => {
    if (sheet) setBar(editCell(sheet.getCell(active.row, active.col)))
  }, [sheet, active])

  useEffect(() => {
    const stop = () => { pointerDown.current = false }
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [])

  useEffect(() => {
    if (!editing) return
    const field = input.current
    field?.focus()
    if (field) field.setSelectionRange(field.value.length, field.value.length)
  }, [editing])

  function persisted() {
    if (!currentBook.current) return
    recalculate(currentBook.current)
    if (sheet) setBar(editCell(sheet.getCell(active.row, active.col)))
    redraw(value => value + 1)
    onChange(async () => serialize.current(currentBook.current!), legacy ? () => writeWorkbook(currentBook.current!) : undefined)
  }

  function addHistory(mutation: Mutation) {
    history.current.past.push(mutation)
    if (history.current.past.length > 30) history.current.past.shift()
    history.current.future = []
    persisted()
  }

  async function perform(action: () => Promise<void>) {
    if (doing.current || readOnly) return
    doing.current = true
    onPending(true)
    setBusy(true)
    try { await action() }
    catch (error) { onError(error) }
    finally { doing.current = false; onPending(false); setBusy(false) }
  }

  function undo(redo: boolean) {
    if (readOnly) return
    void perform(async () => {
      const { past, future } = history.current
      const from = redo ? future : past
      const to = redo ? past : future
      const operation = from.at(-1)
      if (!operation) return
      if (redo) await operation.redo()
      else await operation.undo()
      from.pop()
      to.push(operation)
      persisted()
    })
  }

  function applyCells(items: { cell: Coord; value: CellValue }[]) {
    if (readOnly) return
    if (!sheet || doing.current || !items.length) return
    const id = sheet.id
    const previous = items.map(({ cell }) => ({ cell, value: sheet.getCell(cell.row, cell.col).value }))
    const apply = (values: typeof items) => {
      const worksheet = currentBook.current?.getWorksheet(id)
      if (!worksheet) return
      for (const { cell, value } of values) {
        const target = worksheet.getCell(cell.row, cell.col).master
        target.value = value
        if (legacy) {
          let updates = edits.current.get(id)
          if (!updates) edits.current.set(id, updates = new Set())
          updates.add(target.address)
        }
      }
    }
    apply(items)
    addHistory({ undo: () => apply(previous), redo: () => apply(items) })
  }

  function startFind(replace = false) {
    setFind(true)
    setReplacing(replace)
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select() })
  }

  useFindShortcut(startFind)

  function revealSearchCell(location: { sheet: number; row: number; col: number }) {
    const worksheet = book?.worksheets[location.sheet]
    if (!worksheet) return
    setSheetId(worksheet.id)
    move(location.row, location.col, false, 'center')
  }

  useEffect(() => {
    if (!book || target?.location.kind !== 'sheet') return
    const location = target.location
    const found = findSheetCells(book, target.query)
    const index = found.findIndex(match => match.sheet === location.sheet && match.row === location.row && match.col === location.col)
    setFind(true)
    setReplacing(false)
    setQuery(target.query)
    setMatchIndex(Math.max(index, 0))
    revealSearchCell(found[index] ?? found[0] ?? location)
  }, [book, target])

  function changeQuery(value: string) {
    setQuery(value)
    setMatchIndex(0)
    if (book && value) {
      const match = findSheetCells(book, value, 1)[0]
      if (match) revealSearchCell(match)
    }
  }

  function nextSearchCell(step: number) {
    if (!matches.length) return
    const index = (matchPosition + step + matches.length) % matches.length
    setMatchIndex(index)
    revealSearchCell(matches[index])
  }

  function replaceSearchCells(all: boolean) {
    if (!book || doing.current || !query) return
    const pattern = literalPattern(query, all)
    const selected = all ? matches : activeMatch ? [activeMatch] : []
    const updates = selected.flatMap(match => {
      const sheet = book.worksheets[match.sheet]
      if (!sheet || !match.replaceable) return []
      const value = sheet.getCell(match.row, match.col).value
      if (typeof value !== 'string') return []
      const updated = value.replace(pattern, () => replacement)
      return updated === value ? [] : [{ ...match, id: sheet.id, before: value, after: updated }]
    })
    if (!updates.length) {
      if (!all) nextSearchCell(1)
      return
    }
    function apply(undo: boolean) {
      for (const update of updates) {
        const sheet = currentBook.current?.getWorksheet(update.id)
        if (!sheet) continue
        const cell = sheet.getCell(update.row, update.col)
        cell.value = undo ? update.before : update.after || null
        if (legacy) {
          let changed = edits.current.get(sheet.id)
          if (!changed) edits.current.set(sheet.id, changed = new Set())
          changed.add(cell.address)
        }
      }
    }
    apply(false)
    addHistory({ undo: () => apply(true), redo: () => apply(false) })
    const remaining = findSheetCells(book, query)
    const after = remaining.findIndex(match => match.sheet > activeMatch.sheet ||
      (match.sheet === activeMatch.sheet && (match.row > activeMatch.row || (match.row === activeMatch.row && match.col > activeMatch.col))))
    const same = remaining.findIndex(match => match.sheet === activeMatch.sheet && match.row === activeMatch.row && match.col === activeMatch.col)
    const next = all ? 0 : same >= 0 && !literalPattern(query, false).test(replacement) ? same : Math.max(after, 0)
    setMatchIndex(next)
    if (remaining[next]) revealSearchCell(remaining[next])
  }

  function layoutMutation(update: (sheet: Worksheet, workbook: Workbook) => void) {
    if (!sheet || !book) return
    void perform(async () => {
      const before = await writeWorkbook(book)
      try {
        update(sheet, book)
        recalculate(book)
        const after = await writeWorkbook(book)
        const reset = async (data: Uint8Array) => {
          const restored = await readWorkbook(data)
          currentBook.current = restored
          setBook(restored)
        }
        addHistory({ undo: () => reset(before), redo: () => reset(after) })
      } catch (error) {
        const restored = await readWorkbook(before)
        currentBook.current = restored
        setBook(restored)
        throw error
      }
    })
  }

  function changeAxis(axis: 'row' | 'column', delta: 1 | -1) {
    if (readOnly) return
    layoutMutation((sheet, workbook) => {
      const index = axis === 'row' ? active.row : active.col
      changeWorksheetAxis(workbook, sheet, axis, index, delta)
    })
  }

  function sort() {
    if (readOnly) return
    if (sheet && sheet.rowCount > 2) layoutMutation(sheet => sortWorksheetRows(sheet, active.col))
  }

  function move(row: number, col: number, extend = false, reveal: boolean | 'nearest' | 'center' = true) {
    const position = { row: Math.min(MAX_ROWS, Math.max(1, row)), col: Math.min(MAX_COLS, Math.max(1, col)) }
    revealActive.current = reveal === true ? 'nearest' : reveal
    setActive(position)
    if (!extend) setAnchor(position)
  }

  function onScroll() {
    if (scrollFrame.current !== null) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null
      const container = grid.current
      if (editingRef.current && container && input.current) {
        const start = (active.row - 1) * ROW_HEIGHT
        const left = offsets[active.col - 1]
        if (start + ROW_HEIGHT < container.scrollTop || start > container.scrollTop + container.clientHeight
          || offsets[active.col] < container.scrollLeft || left > container.scrollLeft + container.clientWidth) {
          finish(input.current.value)
          container.focus({ preventScroll: true })
        }
      }
      measureGrid()
      if (container && container.clientHeight > 0) {
        sheetViewMemory.set(path, {
          top: container.scrollTop,
          left: container.scrollLeft,
          sheetId: sheet?.id,
          row: active.row,
          col: active.col,
        })
      }
    })
  }

  function begin(text: string) {
    if (doing.current || readOnly) return
    scrollToCell(active)
    measureGrid()
    setDraft(text)
    editingRef.current = true
    setEditing(true)
  }

  function finish(value: string, cancel = false) {
    if (!editingRef.current) return
    editingRef.current = false
    setEditing(false)
    if (!cancel && sheet && value !== editCell(sheet.getCell(active.row, active.col))) {
      applyCells([{ cell: active, value: delimited ? value : readCell(value) }])
    }
  }

  const range = {
    firstRow: Math.min(anchor.row, active.row), lastRow: Math.max(anchor.row, active.row),
    firstCol: Math.min(anchor.col, active.col), lastCol: Math.max(anchor.col, active.col),
  }

  function copy(event: ClipboardEvent) {
    if (!sheet || editingRef.current) return
    const text: string[] = []
    for (let row = range.firstRow; row <= range.lastRow; row += 1) {
      const values = []
      for (let col = range.firstCol; col <= range.lastCol; col += 1) {
        values.push(displayCell(sheet.getCell(row, col)).replace(/[\t\r\n]/g, ' '))
      }
      text.push(values.join('\t'))
    }
    event.clipboardData.setData('text/plain', text.join('\n'))
    event.preventDefault()
  }

  function paste(event: ClipboardEvent) {
    if (readOnly) return
    if (editingRef.current || doing.current) return
    const lines = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
    const items = lines.flatMap((line, row) => line.split('\t').map((text, col) =>
      ({ cell: { row: range.firstRow + row, col: range.firstCol + col }, value: delimited ? text : readCell(text) })))
    if (items.some(({ cell }) => cell.row > MAX_ROWS || cell.col > MAX_COLS)) {
      onError('粘贴区域超过了工作表边界。')
      return
    }
    event.preventDefault()
    applyCells(items)
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (editingRef.current || doing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    const { key, shiftKey } = event
    if (event.metaKey || event.ctrlKey) {
      if (key.toLowerCase() === 'z' || key.toLowerCase() === 'y') {
        event.preventDefault()
        undo(shiftKey || key.toLowerCase() === 'y')
      }
      return
    }
    if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault()
      const items = []
      for (let row = range.firstRow; row <= range.lastRow; row += 1) {
        for (let col = range.firstCol; col <= range.lastCol; col += 1) {
          items.push({ cell: { row, col }, value: null })
        }
      }
      applyCells(items)
      return
    }
    if (key === 'Enter' || key === 'F2') {
      event.preventDefault()
      if (key === 'F2' && sheet) begin(editCell(sheet.getCell(active.row, active.col)))
      else move(active.row + (shiftKey ? -1 : 1), active.col)
      return
    }
    if (key === 'PageDown' || key === 'PageUp') {
      event.preventDefault()
      const rows = Math.max(1, Math.floor((viewport.height - HEADER_HEIGHT) / ROW_HEIGHT))
      move(active.row + (key === 'PageDown' ? rows : -rows), active.col, shiftKey)
      return
    }
    if (key === 'Tab' || key.startsWith('Arrow')) {
      event.preventDefault()
      const row = active.row + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)
      const col = active.col + (key === 'ArrowRight' || (key === 'Tab' && !shiftKey) ? 1 : key === 'ArrowLeft' || key === 'Tab' ? -1 : 0)
      move(row, col, shiftKey && key !== 'Tab')
      return
    }
    if (!event.altKey && key.length === 1) {
      event.preventDefault()
      begin(key)
    }
  }

  function startResize(event: PointerEvent<HTMLSpanElement>, col: number) {
    if (!sheet || doing.current) return
    event.stopPropagation()
    const previous = sheet.getColumn(col).width || 14
    const firstX = event.clientX
    const handle = event.currentTarget
    const id = sheet.id
    handle.setPointerCapture(event.pointerId)
    const setWidth = (width: number) => {
      const worksheet = currentBook.current?.getWorksheet(id)
      if (worksheet) worksheet.getColumn(col).width = width
    }
    let width = previous
    const resize = (moveEvent: globalThis.PointerEvent) => {
      width = Math.max(5, Math.min(48, previous + (moveEvent.clientX - firstX) / (8 * scale)))
      setWidth(width)
      redraw(value => value + 1)
    }
    const end = (endEvent: globalThis.PointerEvent) => {
      handle.removeEventListener('pointermove', resize)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      if (endEvent.type === 'pointercancel') {
        setWidth(previous)
        redraw(value => value + 1)
      } else if (width !== previous) addHistory({ undo: () => setWidth(previous), redo: () => setWidth(width) })
    }
    handle.addEventListener('pointermove', resize)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  if (error) return <div className="center-state"><h1>无法打开此表格</h1><p>{error}</p></div>
  if (!sheet || !book) return <div className="center-state">正在加载表格…</div>
  const { startRow, endRow, startCol, endCol } = getVisibleGrid(viewport, rowCount, offsets)
  const rowNumbers = Array.from({ length: endRow - startRow }, (_, index) => startRow + index + 1)
  const colNumbers = Array.from({ length: endCol - startCol }, (_, index) => startCol + index + 1)
  const spacerColumns = Number(startCol > 0) + Number(endCol < columnCount)
  const tableColumnSpan = 1 + colNumbers.length + spacerColumns
  const selection = range.firstCol === range.lastCol && range.firstRow === range.lastRow
    ? `${columnName(active.col)}${active.row}`
    : `${columnName(range.firstCol)}${range.firstRow}:${columnName(range.lastCol)}${range.lastRow}`

  return (
    <section className="editor-pane sheet-pane">
      <div className="editor-toolbar" role="toolbar" aria-label="表格工具栏">
        <button title="撤销 ⌘Z" aria-label="撤销" disabled={busy || !!readOnly || !history.current.past.length} onClick={() => undo(false)}><Undo2 size={17} /></button>
        <button title="重做 ⌘⇧Z" aria-label="重做" disabled={busy || !!readOnly || !history.current.future.length} onClick={() => undo(true)}><Redo2 size={17} /></button>
        {!legacy && <><i />
        <button title="在当前行之前插入" disabled={busy || !!readOnly} onClick={() => changeAxis('row', 1)}><Rows2 size={16} /> <span>插入行</span></button>
        <button title="删除当前行" aria-label="删除当前行" disabled={busy || !!readOnly} onClick={() => changeAxis('row', -1)}><Minus size={15} /></button>
        <i />
        <button title="在当前列之前插入" disabled={busy || !!readOnly} onClick={() => changeAxis('column', 1)}><Columns2 size={16} /> <span>插入列</span></button>
        <button title="删除当前列" aria-label="删除当前列" disabled={busy || !!readOnly} onClick={() => changeAxis('column', -1)}><Minus size={15} /></button>
        <i />
        <button title="按当前列升序排序，保留首行" disabled={busy || !!readOnly} onClick={sort}><ArrowDownAZ size={18} /> <span>升序</span></button></>}
        <div className="toolbar-space" />
        {readOnly && <span className="toolbar-readonly-hint" title="只读模式 · 点击顶部「只读」标签可切换回可编辑">只读模式</span>}
        <button aria-label="查找当前工作簿" title="查找当前工作簿 ⌘F" onClick={() => startFind()}><Search size={16} /></button>
      </div>
      {find && <FindBar input={findInput} query={query} index={matchPosition} count={matches.length}
        onChange={changeQuery} onNext={nextSearchCell} onClose={() => { setFind(false); grid.current?.focus() }}
        replacement={replacing && !readOnly ? {
          value: replacement, canReplace: !busy && !!activeMatch?.replaceable,
          canReplaceAll: !busy && matches.some(match => match.replaceable),
          onChange: setReplacement, onReplace: replaceSearchCells,
        } : undefined} />}
      {find && replacing && <small className="sheet-replace-hint">替换适用于文本单元格。公式与其他类型可查找。</small>}
      <div className="formula-bar">
        <label className="cell-address" htmlFor="cell-formula">{selection}</label>
        <span aria-hidden="true" className="formula-symbol">ƒx</span>
        <input id="cell-formula" aria-label={delimited ? '单元格内容' : '单元格内容或公式'} placeholder={delimited ? '输入内容' : '输入内容，或输入 = 开始计算'} value={bar} readOnly={busy || !!readOnly} onChange={event => setBar(event.target.value)}
          onBlur={event => {
            if (cancelBarBlur.current) cancelBarBlur.current = false
            else if (event.currentTarget.value !== editCell(sheet.findRow(active.row)?.findCell(active.col))) {
              applyCells([{ cell: active, value: delimited ? event.currentTarget.value : readCell(event.currentTarget.value) }])
            }
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              grid.current?.focus({ preventScroll: true })
              const offset = event.shiftKey ? -1 : 1
              move(active.row + (event.key === 'Enter' ? offset : 0), active.col + (event.key === 'Tab' ? offset : 0))
            } else if (event.key === 'Escape') {
              event.preventDefault(); event.stopPropagation()
              cancelBarBlur.current = true
              setBar(editCell(sheet.findRow(active.row)?.findCell(active.col)))
              grid.current?.focus({ preventScroll: true })
            }
          }} />
      </div>
      <div className="grid-scroll" ref={grid} style={{ zoom: scale }} tabIndex={0} data-editor-focus
        aria-label={displayName(path) + ' 工作表'} onScroll={onScroll} onKeyDown={onKey} onCopy={copy} onPaste={paste}>
        <table className="sheet-grid" style={{ width: GUTTER_WIDTH + offsets[columnCount] }}
          role="grid" aria-label="单元格" aria-busy={busy} aria-rowcount={rowCount + 1} aria-colcount={columnCount + 1}>
          <colgroup>
            <col style={{ width: GUTTER_WIDTH }} />
            {startCol > 0 && <col style={{ width: offsets[startCol] }} />}
            {colNumbers.map(col => <col key={col} style={{ width: offsets[col] - offsets[col - 1] }} />)}
            {endCol < columnCount && <col style={{ width: offsets[columnCount] - offsets[endCol] }} />}
          </colgroup>
          <thead><tr><th className="grid-corner" />
            {startCol > 0 && <th className="grid-spacer-column" aria-hidden="true" />}
            {colNumbers.map(col => <th scope="col" key={col} className={active.col === col ? 'highlight-axis' : ''}>
              {columnName(col)}{!legacy && !delimited && <span className="column-handle" title="拖动调整列宽" onPointerDown={event => startResize(event, col)} />}
            </th>)}
            {endCol < columnCount && <th className="grid-spacer-column" aria-hidden="true" />}
          </tr></thead>
          <tbody>
            {startRow > 0 && <tr className="grid-spacer-row" aria-hidden="true"><td colSpan={tableColumnSpan} style={{ height: startRow * ROW_HEIGHT }} /></tr>}
            {rowNumbers.map(row => <tr key={row} aria-rowindex={row + 1}>
              <th scope="row" className={active.row === row ? 'highlight-axis' : ''}>{row}</th>
              {startCol > 0 && <td className="grid-spacer-column" aria-hidden="true" />}
              {colNumbers.map(col => {
                const cell = sheet.findRow(row)?.findCell(col)
                const current = row === active.row && col === active.col
                const selected = row >= range.firstRow && row <= range.lastRow && col >= range.firstCol && col <= range.lastCol
                const display = displayCell(cell)
                return <td
                  key={col}
                  className={`${selected ? 'selected-cell ' : ''}${current ? 'active-cell ' : ''}${typeof (cell?.result ?? cell?.value) === 'number' ? 'number-cell' : ''}`}
                  data-cell={`${row}:${col}`}
                  aria-label={`${columnName(col)}${row}${display ? ' ' + display : ''}`}
                  aria-selected={selected}
                  aria-colindex={col + 1}
                  onPointerDown={event => {
                    if (event.button !== 0 || doing.current || (current && editingRef.current)) return
                    grid.current?.focus({ preventScroll: true })
                    pointerDown.current = true
                    move(row, col, event.shiftKey, false)
                  }}
                  onPointerEnter={() => { if (pointerDown.current && !doing.current) move(row, col, true, false) }}
                  onDoubleClick={() => { if (current) begin(editCell(cell)) }}
                >
                  {current && editing ? <input
                    ref={input}
                    aria-label="编辑单元格"
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    onBlur={event => finish(event.currentTarget.value)}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return
                      if (event.key === 'Escape') {
                        event.preventDefault(); event.stopPropagation()
                        finish(event.currentTarget.value, true)
                        grid.current?.focus()
                      }
                      if (event.key === 'Enter' || event.key === 'Tab') {
                        event.preventDefault(); event.stopPropagation()
                        finish(event.currentTarget.value)
                        move(row + (event.key === 'Enter' ? (event.shiftKey ? -1 : 1) : 0),
                          col + (event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : 0))
                        grid.current?.focus()
                      }
                    }}
                  /> : <span title={display}>{display}</span>}
                </td>
              })}
              {endCol < columnCount && <td className="grid-spacer-column" aria-hidden="true" />}
            </tr>)}
            {endRow < rowCount && <tr className="grid-spacer-row" aria-hidden="true"><td colSpan={tableColumnSpan} style={{ height: (rowCount - endRow) * ROW_HEIGHT }} /></tr>}
          </tbody>
        </table>
      </div>
      <div className="sheet-bottom">
        <div className="sheet-tabs" aria-label="工作表">
          {book.worksheets.map(tab => <button className={tab.id === sheet.id ? 'active' : ''} key={tab.id} onClick={() => {
            setSheetId(tab.id); move(1, 1); grid.current?.focus({ preventScroll: true })
          }}>{sheetLabels.current.get(tab.name) ?? tab.name}</button>)}
          {!legacy && !delimited && <button aria-label="添加工作表" className="icon-button" onClick={() => layoutMutation((_sheet, workbook) => {
            let index = workbook.worksheets.length + 1
            while (workbook.getWorksheet(`工作表 ${index}`)) index += 1
            const added = workbook.addWorksheet(`工作表 ${index}`)
            setSheetId(added.id); move(1, 1)
          })}><Plus size={15} /></button>}
        </div>
        <div className="sheet-selection" aria-label="选中范围">{selection}</div>
      </div>
    </section>
  )
}
