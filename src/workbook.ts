import ExcelJS, { type Cell, type CellErrorValue, type CellValue, type Worksheet } from 'exceljs'
import FormulaParser, { type Position, type Scalar } from 'fast-formula-parser'

export type { CellValue, Worksheet, Workbook } from 'exceljs'
const errors = new Set(['#N/A', '#REF!', '#NAME?', '#DIV/0!', '#NULL!', '#VALUE!', '#NUM!'])

function formulaError(result: string): CellErrorValue {
  return { error: (errors.has(result) ? result : '#VALUE!') as CellErrorValue['error'] }
}

export async function createWorkbook() {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'ZNote'
  workbook.addWorksheet('工作表 1')
  return writeWorkbook(workbook)
}

export async function readWorkbook(bytes: Uint8Array) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer)
  if (!workbook.worksheets.length) workbook.addWorksheet('工作表 1')
  return workbook
}

export async function writeWorkbook(workbook: ExcelJS.Workbook) {
  workbook.calcProperties.fullCalcOnLoad = true
  return new Uint8Array(await workbook.xlsx.writeBuffer() as ArrayBuffer)
}

export function columnName(index: number) {
  let label = ''
  for (let column = index; column > 0; column = Math.floor((column - 1) / 26)) {
    label = String.fromCharCode(65 + ((column - 1) % 26)) + label
  }
  return label
}

function columnNumber(label: string) {
  return [...label].reduce((sum, letter) => sum * 26 + letter.toUpperCase().charCodeAt(0) - 64, 0)
}

export function readCell(input: string): CellValue {
  if (!input) return null
  if (input.length > 1 && input.startsWith('=')) return { formula: input.slice(1) }
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const date = new Date(input + 'T00:00:00Z')
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === input) return date
  }
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(input) && Number.isFinite(Number(input))) {
    return Number(input)
  }
  return input
}

function cellText(value: CellValue): string {
  if (value == null) return ''
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10)
  if (typeof value !== 'object') return String(value)
  if ('error' in value) return value.error
  if ('richText' in value) return value.richText.map(part => part.text).join('')
  if ('hyperlink' in value) return value.text
  if ('result' in value) return cellText(value.result)
  return ''
}

export function displayCell(cell?: Cell) {
  return cellText(cell?.value)
}

export function editCell(cell?: Cell) {
  return cell?.formula == null ? displayCell(cell) : '=' + cell.formula
}

function toScalar(value: CellValue): Scalar {
  if (value instanceof Date) return Math.round(value.getTime() / 86_400_000) + 25569
  if (value == null) return null
  if (typeof value !== 'object') return value
  if ('error' in value) return new FormulaParser.FormulaError(value.error)
  return cellText(value)
}

export function recalculate(workbook: ExcelJS.Workbook) {
  const values = new Map<string, Scalar>()
  const visiting = new Set<string>()
  const parsers: FormulaParser[] = []
  const active: Worksheet[] = []

  function evaluate(sheet: Worksheet, cell: Cell): Scalar {
    if (cell.formula == null) return toScalar(cell.value)
    const key = `${sheet.id}:${cell.address}`
    if (values.has(key)) return values.get(key)!
    if (visiting.has(key) || active.length >= 64) return new FormulaParser.FormulaError('#REF!')
    const depth = active.length
    active.push(sheet)
    visiting.add(key)
    let result: Scalar
    try {
      // A nested formula needs its own parser because each parser holds the active token stream.
      parsers[depth] ??= new FormulaParser({
        onCell(position) { return fromPosition(active[depth], position) },
        onRange(range) {
          const rows = range.to.row - range.from.row + 1
          const cols = range.to.col - range.from.col + 1
          if (rows * cols > 100_000) throw new Error('Range exceeds calculation limit')
          return Array.from({ length: rows }, (_item, row) => Array.from({ length: cols }, (_value, col) =>
            fromPosition(active[depth], { row: range.from.row + row, col: range.from.col + col, sheet: range.sheet })))
        },
      })
      result = parsers[depth].parse(cell.formula, { row: Number(cell.row), col: Number(cell.col), sheet: sheet.name })
      if (typeof result === 'number' && !Number.isFinite(result)) result = new FormulaParser.FormulaError('#NUM!')
      if (typeof result === 'object' && result && !('error' in result)) result = new FormulaParser.FormulaError('#VALUE!')
    } catch {
      result = cell.result === undefined ? new FormulaParser.FormulaError('#VALUE!') : toScalar(cell.result)
    } finally {
      active.pop()
      visiting.delete(key)
    }
    values.set(key, result)
    return result
  }

  function fromPosition(current: Worksheet, position: Position): Scalar {
    const sheet = position.sheet ? workbook.getWorksheet(position.sheet) : current
    if (!sheet) return new FormulaParser.FormulaError('#REF!')
    const row = sheet.findRow(position.row)
    const cell = row?.findCell(position.col)
    return cell ? evaluate(sheet, cell) : null
  }

  const formulas: { cell: Cell; value: ReturnType<typeof evaluate> }[] = []
  workbook.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => {
    if (cell.formula != null) formulas.push({ cell, value: evaluate(sheet, cell) })
  })))
  for (const { cell, value } of formulas) {
    const existing = cell.value
    if (!existing || typeof existing !== 'object') continue
    const result = value && typeof value === 'object' ? formulaError(value.error) : value ?? undefined
    if ('formula' in existing || 'sharedFormula' in existing) cell.value = { ...existing, result }
  }
}

type Axis = 'row' | 'column'

interface Reference {
  sheet?: string
  fixedColumn: string
  column: string
  fixedRow: string
  row: string
}

const maxRow = 1_048_576
const maxColumn = 16_384

function addressPattern(suffix: 'First' | 'Last') {
  return String.raw`(?:(?<sheet${suffix}>'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?<fixedColumn${suffix}>\$?)(?<column${suffix}>[A-Z]{1,3})(?<fixedRow${suffix}>\$?)(?<row${suffix}>[1-9][0-9]{0,6})`
}

const addresses = new RegExp(
  String.raw`"(?:[^"]|"")*"|\[[^\]]*\]|(?<![\p{L}\p{N}_.$!:\]])${addressPattern('First')}(?:(?<separator>\s*:\s*)${addressPattern('Last')})?(?![\p{L}\p{N}_.$!:(]|\s*\()`,
  'giu',
)

function renderAddress(reference: Reference, axis: Axis, value: number) {
  if (value < 1 || value > (axis === 'row' ? maxRow : maxColumn)) return '#REF!'
  const sheet = reference.sheet ? reference.sheet + '!' : ''
  const column = axis === 'column' && value !== columnNumber(reference.column) ? columnName(value) : reference.column
  const row = axis === 'row' ? value : reference.row
  return sheet + reference.fixedColumn + column + reference.fixedRow + row
}

function rewriteFormula(
  formula: string,
  rewrite: (first: Reference, last: Reference | null, separator: string) => string | undefined,
) {
  return formula.replace(addresses, (match: string, ...args: unknown[]) => {
    const groups = args.at(-1) as Record<string, string | undefined>
    function read(suffix: 'First' | 'Last') {
      const column = groups['column' + suffix]
      const row = groups['row' + suffix]
      if (!column || !row || Number(row) > maxRow || columnNumber(column) > maxColumn) return null
      return {
        sheet: groups['sheet' + suffix],
        fixedColumn: groups['fixedColumn' + suffix] ?? '',
        column,
        fixedRow: groups['fixedRow' + suffix] ?? '',
        row,
      }
    }
    const first = read('First')
    const last = read('Last')
    if (!first || (groups.separator && !last)) return match
    return rewrite(first, last, groups.separator ?? '') ?? match
  })
}

function rangeText(first: string, last: string, separator: string) {
  return first === '#REF!' || last === '#REF!' ? '#REF!' : first + separator + last
}

function referenceOwner(qualifier: string | undefined, fallback: string) {
  return qualifier?.replace(/^'|'$/g, '').replace(/''/g, "'") ?? fallback
}

function coordinate(reference: Reference, axis: Axis) {
  return axis === 'row' ? Number(reference.row) : columnNumber(reference.column)
}

function rewriteForSplice(formula: string, current: Worksheet, target: Worksheet, axis: Axis, index: number, delta: -1 | 1) {
  return rewriteFormula(formula, (first, last, separator) => {
    const from = referenceOwner(first.sheet, current.name)
    const to = referenceOwner(last?.sheet, from)
    const targetName = target.name.toLowerCase()
    if (from.toLowerCase() !== targetName || to.toLowerCase() !== targetName) return
    const firstIndex = coordinate(first, axis)
    const lastIndex = last ? coordinate(last, axis) : firstIndex
    if (delta === -1 && firstIndex === index && lastIndex === index) return '#REF!'
    const adjust = (value: number, other: number) => {
      if (value < index) return value
      if (value === index && delta === -1) return other > value ? value : value - 1
      return value + delta
    }
    const start = renderAddress(first, axis, adjust(firstIndex, lastIndex))
    if (!last) return start
    return rangeText(start, renderAddress(last, axis, adjust(lastIndex, firstIndex)), separator)
  })
}

function eachFormula(sheet: Worksheet, visit: (cell: Cell) => void) {
  sheet.eachRow(row => row.eachCell(cell => {
    if (cell.type === ExcelJS.ValueType.Formula) visit(cell)
  }))
}

function expandSharedFormulas(sheet: Worksheet) {
  const updates: { cell: Cell; value: CellValue }[] = []
  eachFormula(sheet, cell => {
    const value = cell.value
    if (value && typeof value === 'object' && (
      'sharedFormula' in value || ('shareType' in value && value.shareType === 'shared')
    )) {
      updates.push({ cell, value: { formula: cell.formula, result: cell.result } })
    }
  })
  for (const { cell, value } of updates) cell.value = value
}

export function changeWorksheetAxis(workbook: ExcelJS.Workbook, target: Worksheet, axis: Axis, index: number, delta: -1 | 1) {
  if (target.hasMerges) throw new Error('这张表包含合并单元格，无法安全调整行列。')
  workbook.eachSheet(expandSharedFormulas)
  if (axis === 'row') {
    if (delta === 1) target.spliceRows(index, 0, [])
    else target.spliceRows(index, 1)
  } else {
    if (delta === 1) target.spliceColumns(index, 0, [])
    else target.spliceColumns(index, 1)
  }
  workbook.eachSheet(sheet => eachFormula(sheet, cell => {
    const value = cell.value
    if (!value || typeof value !== 'object' || !('formula' in value) || !value.formula) return
    const formula = rewriteForSplice(value.formula, sheet, target, axis, index, delta)
    if (formula !== value.formula) cell.value = { ...value, formula, result: undefined }
  }))
}

const sortCollator = new Intl.Collator('zh-CN', { numeric: true })

function sortKey(cell?: Cell) {
  const value = cell?.result ?? cell?.value
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  return cellText(value)
}

function moveFormula(value: CellValue, distance: number): CellValue {
  if (!distance || !value || typeof value !== 'object' || !('formula' in value) || !value.formula) return value
  const formula = rewriteFormula(value.formula, (first, last, separator) => {
    const render = (reference: Reference) => renderAddress(reference, 'row',
      Number(reference.row) + (reference.fixedRow ? 0 : distance))
    return last ? rangeText(render(first), render(last), separator) : render(first)
  })
  return { ...value, formula, result: undefined }
}

export function sortWorksheetRows(sheet: Worksheet, column: number) {
  const rows = new Map<number, ReturnType<Worksheet['getRow']>>()
  sheet.eachRow((row, index) => {
    if (index > 1) rows.set(index, row)
  })
  if (rows.size < 2) return
  if (sheet.hasMerges) throw new Error('这张表包含合并单元格，无法安全排序。')

  expandSharedFormulas(sheet)
  const records = [...rows.values()].map(row => {
    const cells: { column: number; value: CellValue; style: Cell['style']; note: Cell['note'] }[] = []
    for (let col = 1; col <= row.cellCount; col += 1) {
      const cell = row.findCell(col)
      if (cell) cells.push({ column: col, value: cell.value, style: cell.style, note: cell.note })
    }
    return { source: row.number, cells, key: sortKey(row.findCell(column)), height: row.height }
  })
  records.sort((left, right) => {
    if (left.key === '') return right.key === '' ? 0 : 1
    if (right.key === '') return -1
    if (typeof left.key === 'number' && typeof right.key === 'number') return left.key - right.key
    return sortCollator.compare(String(left.key), String(right.key))
  })
  // Retain gaps between records and keep row 1 in place.
  const positions = [...rows.keys()]
  records.forEach((record, index) => {
    const number = positions[index]
    if (record.source === number) return
    const row = rows.get(number)!
    row.values = []
    row.height = record.height
    for (const item of record.cells) {
      const cell = row.getCell(item.column)
      cell.value = moveFormula(item.value, number - record.source)
      cell.style = item.style
      if (item.note) cell.note = item.note
    }
  })
}
