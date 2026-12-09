import { displayCell, editCell, readWorkbook, recalculate, type Workbook } from './workbook'
import { literalPattern } from './textSearch'

export function sheetFormat(path: string) {
  const extension = path.split('.').at(-1)?.toLowerCase()
  switch (extension) {
    case 'xls': case 'xlsm': case 'xlsb': case 'ods': case 'csv': case 'tsv': return extension
    default: return 'xlsx'
  }
}

export async function readSearchWorkbook(path: string, bytes: Uint8Array, text?: string): Promise<Workbook> {
  const format = sheetFormat(path)
  if (format === 'xlsx') {
    const workbook = await readWorkbook(bytes)
    recalculate(workbook)
    return workbook
  }
  const { openDelimited, openLegacyWorkbook } = await import('./alternateWorkbook')
  return (format === 'csv' || format === 'tsv'
    ? openDelimited(text ?? '', format === 'csv' ? ',' : '\t')
    : openLegacyWorkbook(bytes, format)).book
}

export function findSheetCells(workbook: Workbook, query: string, limit = Infinity) {
  const hits: { sheet: number; row: number; col: number; text: string; replaceable: boolean }[] = []
  if (!query) return hits
  const matcher = literalPattern(query, false)
  for (const [sheet, worksheet] of workbook.worksheets.entries()) {
    worksheet.eachRow(row => row.eachCell(cell => {
      if (hits.length >= limit || cell.master !== cell) return
      const displayed = displayCell(cell)
      const formula = cell.formula == null ? '' : editCell(cell)
      const text = matcher.test(displayed) ? displayed : matcher.test(formula) ? formula : ''
      if (text) hits.push({ sheet, row: row.number, col: Number(cell.col), text, replaceable: typeof cell.value === 'string' })
    }))
    if (hits.length >= limit) break
  }
  return hits
}
