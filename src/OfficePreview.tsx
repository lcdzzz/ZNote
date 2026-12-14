import { Search } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { type SearchTarget } from './api'
import { literalMatches } from './textSearch'
import { useFindShortcut } from './documentFind'
import { readOfficeText } from './officeText'
import FindBar from './FindBar'
import WordCount from './WordCount'
import { countWords } from './textMetrics'
import { WrapButton, type TextWrap } from './viewControls'
import { officeViewMemory } from './scrollMemory'

export default function OfficePreview({ path, target, textWrap }: { path: string; target?: SearchTarget; textWrap: TextWrap }) {
  const [sections, setSections] = useState<string[]>()
  const [find, setFind] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const currentMark = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const restoringScroll = useRef(false)
  const matches = useMemo(() => (sections ?? []).flatMap((section, sectionIndex) =>
    literalMatches(section, query).map(range => ({ ...range, section: sectionIndex }))), [sections, query])
  const matchIndex = Math.min(index, Math.max(0, matches.length - 1))
  const slides = /\.pptx?$/i.test(path)
  const wordCount = useMemo(() => sections?.reduce((total, text) => total + countWords(text), 0) ?? 0, [sections])

  useEffect(() => {
    const controller = new AbortController()
    void readOfficeText(path, controller.signal).then(text => {
      if (!controller.signal.aborted) setSections(text)
    }).catch(() => { if (!controller.signal.aborted) setSections([]) })
    return () => controller.abort()
  }, [path])

  useEffect(() => {
    if (!sections || target?.location.kind !== 'office') return
    const section = target.location.section
    const requested = sections.flatMap((text, number) => literalMatches(text, target.query).map(() => number))
    setFind(true)
    setQuery(target.query)
    setIndex(Math.max(0, requested.indexOf(section)))
  }, [sections, target])

  useEffect(() => {
    if (find) currentMark.current?.scrollIntoView({ block: 'center' })
  }, [find, matches, matchIndex])

  useEffect(() => {
    if (!sections || target) return
    const saved = officeViewMemory.get(path)
    const el = scrollRef.current
    if (!saved || !el) return
    restoringScroll.current = true
    const frame = requestAnimationFrame(() => {
      el.scrollTop = saved.top
      el.scrollLeft = saved.left
      restoringScroll.current = false
    })
    return () => { cancelAnimationFrame(frame); restoringScroll.current = false }
  }, [sections, path, target])

  function startFind() {
    setFind(true)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select() })
  }

  useFindShortcut(startFind, false)

  if (!sections) return <div className="center-state"><p>正在提取正文…</p></div>
  if (!sections.some(text => text.trim())) return <div className="center-state"><p>此文件可通过 macOS 快速查看预览。</p></div>

  let number = 0
  return <>
    <div className="editor-toolbar" aria-label="Office 正文工具栏">
      <WrapButton {...textWrap} />
      <button aria-label="查找当前文件" title="查找当前文件 ⌘F" onClick={startFind}><Search size={16} /></button>
      <span className="office-preview-label">正文预览</span>
    </div>
    {find && <FindBar input={input} query={query} index={matchIndex} count={matches.length}
      onChange={value => { setQuery(value); setIndex(0) }}
      onNext={step => { if (matches.length) setIndex((matchIndex + step + matches.length) % matches.length) }}
      onClose={() => setFind(false)} />}
    <div ref={scrollRef} className="preview-scroll office-preview" data-wrap={textWrap.wrap} tabIndex={0} data-editor-focus
      onScroll={event => {
        if (restoringScroll.current) return
        const el = event.currentTarget
        if (el.clientHeight > 0) officeViewMemory.set(path, { top: el.scrollTop, left: el.scrollLeft })
      }}>
      {sections.map((section, sectionIndex) => {
        if (!section.trim()) return null
        let offset = 0
        return <div key={sectionIndex} className="office-section">
          {slides && <p className="office-slide-number">第 {sectionIndex + 1} 张幻灯片</p>}
          <p>{find && literalMatches(section, query).map(({ from, to }) => {
            const start = offset
            offset = to
            const current = number++ === matchIndex
            return <Fragment key={from}>{section.slice(start, from)}
              <mark ref={current ? currentMark : undefined} className={current ? 'find-match current-match' : 'find-match'}>{section.slice(from, to)}</mark>
            </Fragment>
          })}{section.slice(offset)}</p>
        </div>
      })}
    </div>
    <WordCount count={wordCount} />
  </>
}
