import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
after(() => vite.close())
const { createWorkbook, changeWorksheetAxis, readWorkbook, recalculate, sortWorksheetRows, writeWorkbook } =
  await vite.ssrLoadModule('/src/workbook.ts')
const { openDelimited, openLegacyWorkbook } = await vite.ssrLoadModule('/src/alternateWorkbook.ts')

test('selectable spreadsheet formats can be opened, edited and reopened', async () => {
  const xlsx = await readWorkbook(await createWorkbook())
  xlsx.worksheets[0].getCell('A1').value = '测试'
  assert.equal((await readWorkbook(await writeWorkbook(xlsx))).worksheets[0].getCell('A1').value, '测试')
  for (const delimiter of [',', '\t']) {
    const opened = openDelimited('', delimiter)
    opened.book.worksheets[0].getCell('A1').value = '测试'
    const bytes = opened.serialize(opened.book)
    assert.equal(openDelimited(new TextDecoder().decode(bytes), delimiter).book.worksheets[0].getCell('A1').value, '测试')
  }
})

test('CSV and TSV edits preserve quoting, multiline fields, leading zeroes and line endings', () => {
  for (const separator of [',', '\t']) {
    const text = ['编号', '说明', '备注'].join(separator) + '\r\n'
      + ['001', `"含${separator}引号\n第二行"`, ''].join(separator) + '\r\n'
    const opened = openDelimited(text, separator)
    const sheet = opened.book.worksheets[0]
    assert.equal(sheet.getCell('A2').value, '001')
    assert.equal(sheet.getCell('B2').value, `含${separator}引号\n第二行`)
    sheet.getCell('A2').value = '002'
    assert.equal(new TextDecoder().decode(opened.serialize(opened.book)), text.replace('001', '002'))
  }
})

test('XLS, XLSB, XLSM and ODS cells can be edited and reopened in the original format', () => {
  for (const fileType of ['xls', 'xlsb', 'xlsm', 'ods']) {
    const original = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(original, XLSX.utils.aoa_to_sheet([['001', '将被替换', 3]]), '记录')
    XLSX.utils.book_append_sheet(original, XLSX.utils.aoa_to_sheet([['保留的工作表']]), '汇总')
    const bytes = new Uint8Array(XLSX.write(original, { type: 'array', bookType: fileType === 'xls' ? 'biff8' : fileType }))
    const opened = openLegacyWorkbook(bytes, fileType)
    const sheet = opened.book.worksheets[0]
    sheet.getCell('B1').value = '中文更新'
    sheet.getCell('C1').value = null
    sheet.getCell('C4').value = 11
    const edited = opened.serialize(opened.book, new Map([[sheet.id, new Set(['B1', 'C1', 'C4'])]]))
    const reopened = openLegacyWorkbook(edited, fileType).book
    assert.equal(reopened.worksheets[0].getCell('A1').value, '001', fileType)
    assert.equal(reopened.worksheets[0].getCell('B1').value, '中文更新', fileType)
    assert.equal(reopened.worksheets[0].getCell('C1').value, null, fileType)
    assert.equal(reopened.worksheets[0].getCell('C4').value, 11, fileType)
    assert.equal(reopened.worksheets[1].getCell('A1').value, '保留的工作表', fileType)
  }
})

test('XLSB save rejects edits the writer would discard and an XLSX copy retains them', async () => {
  const raw = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(raw, XLSX.utils.aoa_to_sheet([[1]]), '计算')
  const bytes = new Uint8Array(XLSX.write(raw, { type: 'array', bookType: 'xlsb' }))
  const file = openLegacyWorkbook(bytes, 'xlsb')
  const sheet = file.book.worksheets[0]
  sheet.getCell('B1').value = { formula: 'A1+1', result: 2 }
  assert.throws(() => file.serialize(file.book, new Map([[sheet.id, new Set(['B1'])]])), /XLSX 草稿/)
  const draft = await reopen(file.book)
  assert.equal(draft.worksheets[0].getCell('B1').formula, 'A1+1')
  assert.equal(draft.worksheets[0].getCell('B1').result, 2)
})

async function reopen(workbook) {
  recalculate(workbook)
  return readWorkbook(await writeWorkbook(workbook))
}

test('deleting a range endpoint keeps remaining records on the correct sheet', async () => {
  const book = new ExcelJS.Workbook()
  const ledger = book.addWorksheet('台账')
  const summary = book.addWorksheet('汇总')
  ledger.getCell('A2').value = 10
  ledger.getCell('A3').value = 20
  ledger.getCell('A4').value = 30
  ledger.getCell('B6').value = { formula: 'SUM(A2:A4)' }
  summary.getCell('A1').value = { formula: "SUM('台账'!A2:A4)" }
  summary.getCell('A2').value = { formula: "SUM('台账'!$A$4:$A$2)" }
  summary.getCell('A3').value = { formula: "'台账'!A2" }
  summary.getCell('A4').value = { formula: 'IF(1,"A2:A4","unused")' }
  changeWorksheetAxis(book, ledger, 'row', 2, -1)

  const reopened = await reopen(book)
  const formulas = reopened.getWorksheet('汇总')
  assert.equal(reopened.getWorksheet('台账').getCell('B5').formula, 'SUM(A2:A3)')
  assert.equal(reopened.getWorksheet('台账').getCell('B5').result, 50)
  assert.equal(formulas.getCell('A1').formula, "SUM('台账'!A2:A3)")
  assert.equal(formulas.getCell('A1').result, 50)
  assert.equal(formulas.getCell('A2').formula, "SUM('台账'!$A$3:$A$2)")
  assert.equal(formulas.getCell('A3').formula, '#REF!')
  assert.equal(formulas.getCell('A4').formula, 'IF(1,"A2:A4","unused")')
})

test('column edits grow ranges through insertion and shrink their far edge on deletion', async () => {
  const book = new ExcelJS.Workbook()
  const ledger = book.addWorksheet('Ledger')
  const summary = book.addWorksheet('Summary')
  ledger.addRow([10, 20, 30])
  summary.getCell('B1').value = { formula: 'SUM(Ledger!$A1:C1)' }
  summary.getCell('C1').value = { formula: 'SUM(A1:A2)' }
  changeWorksheetAxis(book, ledger, 'column', 2, 1)
  assert.equal(summary.getCell('B1').formula, 'SUM(Ledger!$A1:D1)')
  changeWorksheetAxis(book, ledger, 'column', 4, -1)
  const reopened = (await reopen(book)).getWorksheet('Summary')
  assert.equal(reopened.getCell('B1').formula, 'SUM(Ledger!$A1:C1)')
  assert.equal(reopened.getCell('B1').result, 30)
  assert.equal(reopened.getCell('C1').formula, 'SUM(A1:A2)')
})

test('sorting keeps formulas relative to their row, preserves styled cells, and leaves blank rows', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Ledger')
  sheet.addRow(['项目', '金额', '两倍', '固定'])
  sheet.getCell('A2').value = '午餐'
  sheet.getCell('B2').value = 30
  sheet.getCell('C2').value = { formula: 'B2*2' }
  sheet.getCell('D2').value = { formula: '$B$2+$B2' }
  sheet.getCell('A2').font = { bold: true }
  sheet.getCell('A2').note = '午餐备注'
  sheet.getCell('A4').value = '早餐'
  sheet.getCell('B4').value = 10
  sheet.getCell('C4').value = { formula: 'B4*2' }
  sheet.getCell('D4').value = { formula: '$B$2+$B4' }
  sortWorksheetRows(sheet, 2)

  const sorted = (await reopen(book)).getWorksheet('Ledger')
  assert.equal(sorted.getCell('A1').value, '项目')
  assert.equal(sorted.getCell('A2').value, '早餐')
  assert.equal(sorted.getCell('A3').value, null)
  assert.equal(sorted.getCell('C2').formula, 'B2*2')
  assert.equal(sorted.getCell('C2').result, 20)
  assert.equal(sorted.getCell('C4').result, 60)
  assert.equal(sorted.getCell('D4').formula, '$B$2+$B4')
  assert.equal(sorted.getCell('A4').font.bold, true)
  assert.equal(sorted.getCell('A4').note, '午餐备注')
})

test('reordering imported shared formulas keeps each row calculable', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Ledger')
  sheet.addRows([['Amount', 'Double'], [30], [10]])
  sheet.fillFormula('B2:B3', 'A2*2', [60, 20])
  const imported = (await reopen(book)).getWorksheet('Ledger')
  sortWorksheetRows(imported, 1)
  const sorted = (await reopen(imported.workbook)).getWorksheet('Ledger')
  assert.equal(sorted.getCell('B2').formula, 'A2*2')
  assert.equal(sorted.getCell('B2').result, 20)
  assert.equal(sorted.getCell('B3').formula, 'A3*2')
  assert.equal(sorted.getCell('B3').result, 60)
})

test('structural edits leave merged worksheets untouched', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Ledger')
  sheet.getCell('A1').value = '项目'
  sheet.getCell('A3').value = '合并单元格'
  sheet.mergeCells('A3:B3')
  sheet.getCell('A4').value = '另一行'
  assert.throws(() => changeWorksheetAxis(book, sheet, 'column', 1, 1), /合并单元格/)
  assert.throws(() => changeWorksheetAxis(book, sheet, 'row', 2, -1), /合并单元格/)
  assert.throws(() => sortWorksheetRows(sheet, 1), /合并单元格/)
  const reopened = (await reopen(book)).getWorksheet('Ledger')
  assert.equal(reopened.getCell('A3').value, '合并单元格')
  assert.equal(reopened.getCell('B3').master.address, 'A3')
  assert.equal(reopened.getCell('A4').value, '另一行')
})
