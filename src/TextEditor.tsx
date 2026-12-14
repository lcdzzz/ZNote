import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { findNext, getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search'
import { Search } from 'lucide-react'
import { Compartment, EditorState } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { editorLanguages, textHighlight } from './textHighlight'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { nameOf, type SearchTarget } from './api'
import { useFindShortcut } from './documentFind'
import { preserveTextEndings } from './textEndings'
import WordCount from './WordCount'
import { countWordChunks, countWords, getSelectedChunks } from './textMetrics'
import { WrapButton, type TextWrap } from './viewControls'
import { textViewMemory } from './scrollMemory'

const wrapping = new Compartment()
const readOnlyMode = new Compartment()
const MAX_MATCH_COUNT = 10_000

const searchMatchCounter = ViewPlugin.fromClass(class {
  private lastDoc: EditorState['doc'] | null = null
  private lastQuery: SearchQuery | null = null
  private ranges: Array<{ from: number; to: number }> = []
  private truncated = false

  constructor(view: EditorView) {
    this.sync(view)
  }

  update(update: ViewUpdate) {
    const open = searchPanelOpen(update.state)
    const wasOpen = searchPanelOpen(update.startState)
    if (!open) {
      if (wasOpen) {
        this.lastDoc = null
        this.lastQuery = null
        this.ranges = []
        this.truncated = false
      }
      return
    }
    const query = getSearchQuery(update.state)
    const prevQuery = getSearchQuery(update.startState)
    if (!wasOpen || update.docChanged || update.selectionSet || !query.eq(prevQuery)) {
      this.sync(update.view)
    }
  }

  private ensureMatches(state: EditorState, query: SearchQuery) {
    if (this.lastDoc === state.doc && this.lastQuery && query.eq(this.lastQuery)) return
    this.lastDoc = state.doc
    this.lastQuery = query
    this.ranges = []
    this.truncated = false
    if (!query.search || !query.valid) return
    const cursor = query.getCursor(state)
    let next = cursor.next()
    while (!next.done) {
      if (this.ranges.length >= MAX_MATCH_COUNT) {
        this.truncated = true
        break
      }
      this.ranges.push({ from: next.value.from, to: next.value.to })
      next = cursor.next()
    }
  }

  private findCurrentIndex(from: number, to: number): number {
    let low = 0
    let high = this.ranges.length - 1
    while (low <= high) {
      const mid = (low + high) >> 1
      const item = this.ranges[mid]
      if (item.from === from && item.to === to) return mid
      if (item.from < from || (item.from === from && item.to < to)) low = mid + 1
      else high = mid - 1
    }
    return -1
  }

  private sync(view: EditorView) {
    if (!view.dom.isConnected || !searchPanelOpen(view.state)) return
    const panel = view.dom.querySelector<HTMLElement>('.cm-search')
    if (!panel) {
      requestAnimationFrame(() => this.sync(view))
      return
    }
    let badge = panel.querySelector<HTMLSpanElement>('.cm-search-count')
    if (!badge) {
      badge = document.createElement('span')
      badge.className = 'cm-search-count'
      badge.setAttribute('role', 'status')
      badge.setAttribute('aria-live', 'polite')
      const searchField = panel.querySelector('input[name="search"]')
      if (searchField?.parentNode === panel) searchField.insertAdjacentElement('afterend', badge)
      else panel.prepend(badge)
    }

    const query = getSearchQuery(view.state)
    if (!query.search) {
      badge.textContent = ''
      badge.hidden = true
      badge.classList.remove('is-empty', 'is-error')
      return
    }
    badge.hidden = false
    if (!query.valid) {
      badge.textContent = '正则无效'
      badge.classList.add('is-error')
      badge.classList.remove('is-empty')
      return
    }

    this.ensureMatches(view.state, query)
    badge.classList.remove('is-error')
    if (this.ranges.length === 0) {
      badge.textContent = '0 处匹配'
      badge.classList.add('is-empty')
      return
    }

    badge.classList.remove('is-empty')
    const totalLabel = this.truncated ? `${MAX_MATCH_COUNT}+` : String(this.ranges.length)
    const { from, to } = view.state.selection.main
    const current = this.findCurrentIndex(from, to)
    badge.textContent = current >= 0 ? `${current + 1} / ${totalLabel} 处` : `共 ${totalLabel} 处`
  }
})

type Props = {
  textWrap: TextWrap
  scale: number
  readOnly?: boolean
  target?: SearchTarget
  path: string
  text: string
  onError: (error: unknown) => void
  onChange: (write: () => Uint8Array) => void
}

export default function TextEditor(props: Props) {
  const [text, setText] = useState(props.text)
  const [selectedChunks, setSelectedChunks] = useState<string[]>()
  const textForCount = useDeferredValue(text)
  const selectedForCount = useDeferredValue(selectedChunks)
  const wordCount = useMemo(() => countWords(textForCount), [textForCount])
  const selectedWordCount = useMemo(
    () => countWordChunks(selectedForCount),
    [selectedForCount],
  )
  const editor = useRef<EditorView>(null)
  const host = useRef<HTMLDivElement>(null)
  const initial = useRef(props)
  const onChange = useRef(props.onChange)
  onChange.current = props.onChange

  useLayoutEffect(() => {
    const { path, text, textWrap, target } = initial.current
    const saved = textViewMemory.get(path)
    const restoreEndings = preserveTextEndings(text)
    const language = new Compartment()
    let disposed = false
    let restoring = !!(saved && !target)
    const initialSelection = saved
      ? { anchor: Math.min(saved.anchor, text.length), head: Math.min(saved.head, text.length) }
      : undefined
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        selection: initialSelection,
        extensions: [
          language.of([]), syntaxHighlighting(textHighlight),
          wrapping.of(textWrap.wrap ? EditorView.lineWrapping : []),
          readOnlyMode.of([EditorState.readOnly.of(!!initial.current.readOnly), EditorView.editable.of(!initial.current.readOnly)]),
          lineNumbers(), highlightActiveLine(), history(), drawSelection(),
          EditorState.phrases.of({
            Find: '查找', Replace: '替换', next: '下一处', previous: '上一处', all: '选中全部',
            'match case': '区分大小写', regexp: '正则表达式', 'by word': '全词匹配',
            replace: '替换', 'replace all': '全部替换', close: '关闭查找',
            'current match': '当前匹配', 'on line': '行号',
          }),
          search({ top: true, literal: true, scrollToMatch: range => EditorView.scrollIntoView(range, { y: 'center' }) }),
          searchMatchCounter,
          keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
          EditorView.contentAttributes.of({
            'aria-label': nameOf(path) + ' 正文', 'data-editor-focus': '', spellcheck: 'false',
            autocorrect: 'off', autocapitalize: 'off',
          }),
          EditorView.updateListener.of(update => {
            if (update.docChanged || update.selectionSet) {
              setSelectedChunks(getSelectedChunks(update.state))
              if (!restoring && update.view.scrollDOM.clientHeight > 0) {
                const { anchor, head } = update.state.selection.main
                textViewMemory.set(path, {
                  top: update.view.scrollDOM.scrollTop,
                  left: update.view.scrollDOM.scrollLeft,
                  anchor,
                  head,
                })
              }
            }
            if (!update.docChanged) return
            const text = restoreEndings(update)
            setText(text)
            onChange.current(() => new TextEncoder().encode(text))
          }),
        ],
      }),
    })
    const saveScroll = () => {
      if (restoring || !view.scrollDOM.isConnected || view.scrollDOM.clientHeight === 0) return
      const { anchor, head } = view.state.selection.main
      textViewMemory.set(path, {
        top: view.scrollDOM.scrollTop,
        left: view.scrollDOM.scrollLeft,
        anchor,
        head,
      })
    }
    const stopRestoring = () => { restoring = false }
    view.scrollDOM.addEventListener('scroll', saveScroll, { passive: true })
    view.scrollDOM.addEventListener('wheel', stopRestoring, { passive: true, once: true })
    view.scrollDOM.addEventListener('pointerdown', stopRestoring, { passive: true, once: true })
    view.dom.addEventListener('keydown', stopRestoring, { passive: true, once: true })
    let restoreFrame = 0
    const applySavedScroll = () => {
      if (!saved || !restoring || disposed) return
      view.scrollDOM.scrollTop = saved.top
      view.scrollDOM.scrollLeft = saved.left
    }
    const mode = LanguageDescription.matchFilename(editorLanguages, nameOf(path).toLowerCase())
    void mode?.load().then(support => {
      if (disposed) return
      view.dispatch({ effects: language.reconfigure(support) })
      if (restoring) requestAnimationFrame(applySavedScroll)
    }).catch(error => {
      if (!disposed) props.onError(error)
    })
    editor.current = view
    if (restoring && saved) {
      applySavedScroll()
      view.contentDOM.focus({ preventScroll: true })
      restoreFrame = requestAnimationFrame(() => {
        applySavedScroll()
        restoreFrame = requestAnimationFrame(() => {
          applySavedScroll()
          restoring = false
        })
      })
    } else {
      view.focus()
    }
    return () => {
      cancelAnimationFrame(restoreFrame)
      saveScroll()
      view.scrollDOM.removeEventListener('scroll', saveScroll)
      view.scrollDOM.removeEventListener('wheel', stopRestoring)
      view.scrollDOM.removeEventListener('pointerdown', stopRestoring)
      view.dom.removeEventListener('keydown', stopRestoring)
      disposed = true
      editor.current = null
      view.destroy()
    }
  }, [])

  useLayoutEffect(() => {
    const view = editor.current
    if (view && view.lineWrapping !== props.textWrap.wrap) {
      view.dispatch({ effects: wrapping.reconfigure(props.textWrap.wrap ? EditorView.lineWrapping : []), scrollIntoView: view.hasFocus })
    }
  }, [props.textWrap.wrap])

  useLayoutEffect(() => {
    editor.current?.dispatch({
      effects: readOnlyMode.reconfigure([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
    })
  }, [props.readOnly])

  useLayoutEffect(() => { editor.current?.requestMeasure() }, [props.scale])

  function startFind(replace: boolean) {
    const view = editor.current
    if (!view) return
    openSearchPanel(view)
    if (replace) {
      const searchField = view.dom.querySelector<HTMLInputElement>('.cm-search input[name="search"]')
      const replacement = view.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
      const field = searchField?.value ? replacement : searchField
      field?.focus()
      field?.select()
    }
  }

  useFindShortcut(startFind)

  useEffect(() => {
    const view = editor.current
    if (!view || props.target?.location.kind !== 'text') return
    openSearchPanel(view)
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: props.target.query, literal: true })),
      selection: { anchor: 0 },
    })
    findNext(view)
  }, [props.target])

  return <section className="editor-pane source-workspace text-workspace">
    <div className="editor-toolbar" aria-label="文本工具栏">
      <WrapButton {...props.textWrap} />
      <button title="查找当前文件 ⌘F" aria-label="查找当前文件" onClick={() => startFind(false)}><Search size={16} />查找</button>
      {props.readOnly && <>
        <div className="toolbar-space" />
        <span className="toolbar-readonly-hint" title="只读模式 · 点击顶部「只读」标签可切换回可编辑">只读模式</span>
      </>}
    </div>
    <div className="source-page"><div className="source-editor" ref={host} /></div>
    <WordCount count={wordCount} selected={selectedWordCount} />
  </section>
}
