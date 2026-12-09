import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

const pdfAssets = import.meta.glob<string>([
  '/node_modules/pdfjs-dist/cmaps/*.bcmap',
  '/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
], { eager: true, query: '?url&no-inline', import: 'default' })

class LocalPdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const folder = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts' }[kind]
    const url = pdfAssets[`/node_modules/pdfjs-dist/${folder}/${filename}`]
    if (!url) throw new Error('PDF 资源不可用。')
    const response = await window.fetch(url)
    if (!response.ok) throw new Error('无法读取 PDF 资源。')
    return new Uint8Array(await response.arrayBuffer())
  }
}

export function openPdf(bytes: Uint8Array) {
  return getDocument({ data: bytes.slice(), BinaryDataFactory: LocalPdfAssets,
    useWorkerFetch: false, useWasm: false, enableXfa: false })
}

export async function pdfPageText(pdf: PDFDocumentProxy, page: number) {
  const source = await pdf.getPage(page)
  const data = await source.getTextContent()
  return data.items.flatMap(item => 'str' in item ? [item.str, item.hasEOL ? ' ' : ''] : [])
    .join('').replace(/\s+/g, ' ').trim()
}
