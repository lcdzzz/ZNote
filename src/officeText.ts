import { api, fromBase64 } from './api'
import JSZip from 'jszip'

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const drawingNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/main'

function readXml(entry: JSZip.JSZipObject): Promise<Document> {
  const limit = 12 * 1024 * 1024
  return new Promise((resolve, reject) => {
    let length = 0
    let xml = ''
    // JSZip's browser stream supports a size limit before the XML is accumulated.
    const stream = (entry as JSZip.JSZipObject & {
      internalStream(type: 'string'): JSZip.JSZipStreamHelper<string>
    }).internalStream('string')
    stream.on('data', chunk => {
      length += chunk.length
      if (length > limit) {
        stream.pause()
        reject(new Error('Office 文件正文过大。'))
      } else xml += chunk
    }).on('error', reject).on('end', () => {
      const data = new DOMParser().parseFromString(xml, 'application/xml')
      if (data.querySelector('parsererror')) reject(new Error('无法读取 Office 文件正文。'))
      else resolve(data)
    }).resume()
  })
}

async function slidesInPresentationOrder(archive: JSZip) {
  const slides = archive.file(/^ppt\/slides\/slide\d+\.xml$/)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  const manifest = archive.file('ppt/presentation.xml')
  const relationships = archive.file('ppt/_rels/presentation.xml.rels')
  if (!manifest || !relationships) return slides
  const [presentation, rels] = await Promise.all([readXml(manifest), readXml(relationships)])
  const links = new Map(Array.from(rels.getElementsByTagNameNS('*', 'Relationship'),
    node => [node.getAttribute('Id'), node.getAttribute('Target')]))
  const ordered = Array.from(presentation.getElementsByTagNameNS('*', 'sldId'), node => {
    const id = Array.from(node.attributes).find(attribute => attribute.localName === 'id' && attribute.namespaceURI)?.value
    const target = id ? links.get(id) : undefined
    if (!target) return null
    const uri = new URL(target, 'https://document.invalid/ppt/')
    return uri.host === 'document.invalid' && /^\/ppt\/slides\/slide\d+\.xml$/.test(uri.pathname)
      ? archive.file(uri.pathname.slice(1)) : null
  })
  return ordered.length && ordered.every(slide => slide !== null) ? ordered : slides
}

export async function readOfficeText(path: string, signal?: AbortSignal): Promise<string[]> {
  const data = await api.officeSearchData(path)
  if (!data || signal?.aborted) return []
  if (!/\.(docx|pptx)$/i.test(path)) return [data]
  const archive = await JSZip.loadAsync(fromBase64(data))
  if (/\.docx$/i.test(path)) {
    const document = archive.file('word/document.xml')
    if (!document) return []
    const xml = await readXml(document)
    return Array.from(xml.getElementsByTagNameNS(wordNamespace, 'p'), paragraph =>
      Array.from(paragraph.getElementsByTagNameNS(wordNamespace, 't'), run => run.textContent ?? '').join(''))
  }
  const slides = await slidesInPresentationOrder(archive)
  const sections: string[] = []
  for (const slide of slides) {
    if (signal?.aborted) return []
    const xml = await readXml(slide)
    sections.push(Array.from(xml.getElementsByTagNameNS(drawingNamespace, 'p'), paragraph =>
      Array.from(paragraph.getElementsByTagNameNS(drawingNamespace, 't'), run => run.textContent ?? '').join('')).join('\n'))
  }
  return sections
}
