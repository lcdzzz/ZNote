import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap, SearchQuery, setSearchQuery, findNext } from '@codemirror/search'
import { Search } from 'lucide-react'
import { Compartment, EditorState } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { editorLanguages, textHighlight } from './textHighlight'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { nameOf, type SearchTarget } from './api'
import { useFindShortcut } from './documentFind'
import { preserveTextEndings } from './textEndings'
import WordCount from './WordCount'
import { countWordChunks, countWords, getSelectedChunks } from './textMetrics'
import { WrapButton, type TextWrap } from './viewControls'

const wrapping = new Compartment()
const readOnlyMode = new Compartment()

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
    const { path, text, textWrap } = initial.current
    const restoreEndings = preserveTextEndings(text)
    const language = new Compartment()
    let disposed = false
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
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
          search({ top: true, literal: true }), keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap]),
          EditorView.contentAttributes.of({
            'aria-label': nameOf(path) + ' 正文', 'data-editor-focus': '', spellcheck: 'false',
            autocorrect: 'off', autocapitalize: 'off',
          }),
          EditorView.updateListener.of(update => {
            if (update.docChanged || update.selectionSet) {
              setSelectedChunks(getSelectedChunks(update.state))
            }
            if (!update.docChanged) return
            const text = restoreEndings(update)
            setText(text)
            onChange.current(() => new TextEncoder().encode(text))
          }),
        ],
      }),
    })
    const mode = LanguageDescription.matchFilename(editorLanguages, nameOf(path).toLowerCase())
    void mode?.load().then(support => {
      if (!disposed) view.dispatch({ effects: language.reconfigure(support) })
    }).catch(error => {
      if (!disposed) props.onError(error)
    })
    editor.current = view
    view.focus()
    return () => { disposed = true; editor.current = null; view.destroy() }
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
