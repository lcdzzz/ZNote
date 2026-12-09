import ExcelJS, { type CellErrorValue, type CellValue } from 'exceljs'
import Papa from 'papaparse'
import { read, utils, write, type CellObject, type WorkBook, type WorkSheet } from 'xlsx'

export type CellEdits = Map<number, Set<string>>

export function openDelimited(text: string, delimiter: string) {
  const parsed = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: false })
  if (parsed.errors.length) throw new Error('表格有未闭合的引号，无法安全编辑。')
  const { linebreak } = parsed.meta
  const hasFinalBreak = text.endsWith(linebreak)
  const rows = parsed.data.slice(0, hasFinalBreak ? -1 : undefined)
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('工作表 1')
  rows.forEach((row, r) => row.forEach((value, c) => { sheet.getCell(r + 1, c + 1).value = value }))

  function serialize(workbook: ExcelJS.Workbook) {
    const sheet = workbook.worksheets[0]
    const records = Array.from({ length: sheet.rowCount }, (_, index) => {
      const row = sheet.findRow(index + 1)
      return Array.from({ length: row?.cellCount ?? 0 }, (_, column) => row?.findCell(column + 1)?.value ?? '')
    })
    const data = Papa.unparse(records, { delimiter, newline: linebreak })
    return new TextEncoder().encode(data + (hasFinalBreak ? linebreak : ''))
  }

  return { book, serialize }
}

const readOptions = { bookVBA: true, cellDates: true, cellNF: true, cellStyles: true, xlfn: true }
const cellErrors = new Map<number, CellErrorValue['error']>([
  [0, '#NULL!'], [7, '#DIV/0!'], [15, '#VALUE!'], [23, '#REF!'], [29, '#NAME?'], [36, '#NUM!'], [42, '#N/A'],
])

function readValue(cell: CellObject): CellValue {
  const value = cell.t === 'e'
    ? { error: cellErrors.get(Number(cell.v)) ?? '#VALUE!' } as CellErrorValue
    : cell.v
  return cell.f ? { formula: cell.f, result: value } : value
}

function writeValue(value: CellValue, old?: CellObject): CellObject {
  const style = { z: old?.z, s: old?.s, c: old?.c, l: old?.l }
  if (value == null) return { ...style, t: 'z', v: undefined }
  if (value instanceof Date) return { ...style, t: 'd', v: value, z: old?.z ?? 'yyyy-mm-dd' }
  if (typeof value === 'number') return { ...style, t: 'n', v: value }
  if (typeof value === 'boolean') return { ...style, t: 'b', v: value }
  if (typeof value === 'string') return { ...style, t: 's', v: value }
  if ('formula' in value) {
    const result = writeValue(value.result, old)
    return { ...result, t: result.t === 'z' ? 'n' : result.t, f: value.formula }
  }
  if ('error' in value) return { ...style, t: 'e', v: Array.from(cellErrors).find(([, error]) => error === value.error)?.[0] ?? 15 }
  if ('hyperlink' in value) return { ...style, t: 's', v: value.text, l: { Target: value.hyperlink } }
  throw new Error('这个单元格的内容无法转换成原表格格式。')
}

function cells(sheet: WorkSheet): [string, CellObject][] {
  return Object.entries(sheet).filter(([address]) => !address.startsWith('!'))
}

function occupy(sheet: WorkSheet, address: string) {
  const target = utils.decode_cell(address)
  const range = sheet['!ref'] ? utils.decode_range(sheet['!ref']) : { s: { ...target }, e: { ...target } }
  range.s.r = Math.min(range.s.r, target.r)
  range.s.c = Math.min(range.s.c, target.c)
  range.e.r = Math.max(range.e.r, target.r)
  range.e.c = Math.max(range.e.c, target.c)
  sheet['!ref'] = utils.encode_range(range)
}

function sameValue(expected: CellObject, actual?: CellObject) {
  if (expected.f !== actual?.f || expected.F !== actual?.F) return false
  if (expected.v === undefined || expected.t === 'z') return actual?.v === undefined || actual.t === 'z'
  if (expected.v instanceof Date && actual?.v instanceof Date) return Math.abs(+expected.v - +actual.v) <= 1
  if (typeof expected.v === 'number' && typeof actual?.v === 'number') {
    return Math.abs(expected.v - actual.v) <= Number.EPSILON * Math.max(1, Math.abs(expected.v)) * 4
  }
  return expected.v === actual?.v
}

function sameMacro(expected: Uint8Array | undefined, actual: Uint8Array | undefined) {
  return !expected || (!!actual && expected.length === actual.length && expected.every((byte, i) => byte === actual[i]))
}

export function openLegacyWorkbook(bytes: Uint8Array, format: 'xls' | 'xlsb' | 'xlsm' | 'ods') {
  const original = read(bytes, readOptions)
  const book = new ExcelJS.Workbook()
  const names = new Map<number, string>()
  const labels = new Map<string, string>()
  for (const [index, name] of original.SheetNames.entries()) {
    const source = original.Sheets[name]
    if (source['!type']) continue
    let title = /[\\/?*\[\]:]|^'|'$/.test(name) || name.length > 31 || name === 'History' || book.getWorksheet(name)
      ? `工作表 ${index + 1}` : name
    while (book.getWorksheet(title)) title += '_'
    const sheet = book.addWorksheet(title)
    names.set(sheet.id, name)
    labels.set(title, name)
    for (const [address, cell] of cells(source)) {
      if (cell.t === 'z' && !cell.f) continue
      const target = sheet.getCell(address)
      target.value = readValue(cell)
      if (typeof cell.z === 'string') target.numFmt = cell.z
    }
    for (const range of source['!merges'] ?? []) sheet.mergeCellsWithoutStyle(utils.encode_range(range))
  }
  if (!book.worksheets.length) throw new Error('工作簿里没有可编辑的工作表。')

  function serialize(edited: ExcelJS.Workbook, edits: CellEdits) {
    if (!edits.size) return bytes
    const modified: WorkBook = { ...original, Sheets: { ...original.Sheets } }
    for (const [id, updates] of edits) {
      const name = names.get(id)!
      const source = { ...original.Sheets[name] }
      let changedSheet = false
      for (const address of updates) {
        const value = edited.getWorksheet(id)!.getCell(address).value
        const changed = writeValue(value, source[address])
        if (source[address] && sameValue(source[address], changed)) continue
        if (source[address]?.F) throw new Error('数组公式范围需要在兼容的表格工具中修改。当前编辑可另存为 XLSX 草稿。')
        source[address] = changed
        occupy(source, address)
        changedSheet = true
      }
      if (changedSheet) modified.Sheets[name] = source
    }
    const options = { bookType: format === 'xls' ? 'biff8' as const : format, type: 'array' as const,
      bookVBA: true, cellStyles: true, compression: true }
    if (modified.SheetNames.every(name => modified.Sheets[name] === original.Sheets[name])) return bytes
    const result = new Uint8Array(write(modified, options))
    const reopened = read(result, readOptions)
    const intact = sameMacro(original.vbaraw, reopened.vbaraw) && modified.SheetNames.every(name => {
      const output = reopened.Sheets[name]
      return output && cells(modified.Sheets[name]).every(([address, cell]) => sameValue(cell, output[address]))
    })
    if (!intact) throw new Error('原表格格式无法完整保留单元格、公式或宏。当前编辑可另存为 XLSX 草稿。')
    return result
  }

  return { book, labels, serialize }
}
