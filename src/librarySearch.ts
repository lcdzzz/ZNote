import { api, type Entry, type SearchHit, type SearchLocation } from './api'
import { literalMatches } from './textSearch'

function snippet(text: string, query: string) {
  const match = literalMatches(text, query)[0]
  if (!match) return undefined
  const start = Math.max(0, match.from - 32)
  return (start ? '…' : '') + text.slice(start, Math.max(match.to, start + 140)).replace(/\s+/g, ' ')
}

async function contentHit(entry: Entry, query: string, signal: AbortSignal): Promise<SearchHit | undefined> {
  function hit(text: string, location: SearchLocation): SearchHit | undefined {
    const excerpt = snippet(text, query)
    return excerpt ? { path: entry.path, name: entry.name, snippet: excerpt, location } : undefined
  }
  if (entry.kind === 'office') {
    const { readOfficeText } = await import('./officeText')
    const sections = await readOfficeText(entry.path, signal)
    for (const [section, text] of sections.entries()) {
      const result = hit(text, { kind: 'office', section })
      if (result) return result
    }
    return
  }
  const file = await api.read(entry.path)
  if (signal.aborted) return
  if (entry.kind === 'sheet') {
    const { readSearchWorkbook, findSheetCells } = await import('./sheetSearch')
    const book = await readSearchWorkbook(entry.path, file.bytes, file.text)
    const first = findSheetCells(book, query, 1)[0]
    return first && hit(first.text, { kind: 'sheet', sheet: first.sheet, row: first.row, col: first.col })
  }
  const { openPdf, pdfPageText } = await import('./pdfDocument')
  if (signal.aborted) return
  const task = openPdf(file.bytes)
  const cancel = () => { void task.destroy().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const pdf = await task.promise
    for (let page = 1; page <= pdf.numPages && !signal.aborted; page++) {
      const result = hit(await pdfPageText(pdf, page), { kind: 'pdf', page })
      if (result) return result
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await task.destroy()
  }
}

export async function searchLibrary(query: string, documents: Entry[], signal: AbortSignal, onResults: (hits: SearchHit[]) => void) {
  const base = await api.search(query)
  if (signal.aborted) return
  const hits = new Map(base.map(hit => [hit.path, hit]))
  const emit = () => {
    if (!signal.aborted) onResults([...hits.values()].sort((a, b) =>
      Number(!!(b.location || b.content)) - Number(!!(a.location || a.content)) ||
      a.path.localeCompare(b.path, undefined, { numeric: true })))
  }
  emit()
  const files = documents.filter(entry => ['sheet', 'pdf', 'office'].includes(entry.kind))
  let next = 0
  const lookup = async () => {
    while (!signal.aborted && next < files.length) {
      const entry = files[next++]
      const hit = await contentHit(entry, query, signal).catch(() => undefined)
      if (hit) hits.set(entry.path, hit)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, lookup))
  emit()
}
