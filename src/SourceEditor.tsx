import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorState, StateEffect, StateField, Text } from '@codemirror/state'
import {
  Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { preserveTextEndings } from './textEndings'
import { editorLanguages, syntaxStyles } from './textHighlight'
import { getSelectedChunks } from './textMetrics'
import { useLayoutEffect, useRef, type RefObject } from 'react'

const lineWrapping = new Compartment()
const readOnlyMode = new Compartment()
const markdownHighlight = HighlightStyle.define([
  ...syntaxStyles,
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6],
    color: 'var(--accent-dark)', fontWeight: '650' },
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.quote, tags.processingInstruction, tags.separator], color: 'var(--muted)' },
  { tag: [tags.monospace, tags.inserted], color: 'var(--source-code)' },
  { tag: [tags.link, tags.url, tags.labelName], color: 'var(--source-link)' },
])

type Match = { from: number; to: number }

const searchMarks = StateEffect.define<{ matches: Match[]; index: number }>()
const sourceSearch = StateField.define({
  create: () => Decoration.none,
  update(previous, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(searchMarks)) {
        return Decoration.set(effect.value.matches.map(({ from, to }, index) =>
          Decoration.mark({ class: index === effect.value.index ? 'find-match current-match' : 'find-match' }).range(from, to)))
      }
    }
    return previous.map(transaction.changes)
  },
  provide: field => EditorView.decorations.from(field),
})

export type SourceEditorHandle = {
  caret: () => number
  focus: () => void
  insertLine: (text: string) => void
  reveal: (from: number, to: number) => void
  replace: (matches: Match[], replacement: string) => void
}

type Props = {
  matches: Match[]
  matchIndex: number
  text: string
  selection: { anchor: number; head?: number }
  wrap: boolean
  readOnly?: boolean
  scale: number
  editorRef: RefObject<SourceEditorHandle | null>
  onChange: (text: string) => void
  onSelectionChange?: (chunks: string[] | undefined) => void
  onPasteFiles: (files: File[]) => void
}

export default function SourceEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView>(null)
  const initial = useRef({ text: props.text, selection: props.selection, wrap: props.wrap, readOnly: props.readOnly })
  const callbacks = useRef(props)
  callbacks.current = props
  const { editorRef, wrap } = props

  useLayoutEffect(() => {
    const parent = host.current
    if (!parent) return
    const { text, selection, wrap, readOnly } = initial.current
    const restoreEndings = preserveTextEndings(text)
    const state = EditorState.create({
      doc: text,
      extensions: [
        sourceSearch,
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        drawSelection(),
        markdown({ base: markdownLanguage, codeLanguages: editorLanguages, addKeymap: false, completeHTMLTags: false, pasteURLAsLink: false }),
        syntaxHighlighting(markdownHighlight),
        lineWrapping.of(wrap ? EditorView.lineWrapping : []),
        readOnlyMode.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
        placeholder('开始写 Markdown…'),
        EditorView.contentAttributes.of({
          'aria-label': 'Markdown 源码', 'data-editor-focus': '', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off',
        }),
        EditorView.updateListener.of(update => {
          if (update.docChanged || update.selectionSet) {
            callbacks.current.onSelectionChange?.(getSelectedChunks(update.state))
          }
          if (update.docChanged) callbacks.current.onChange(restoreEndings(update))
        }),
        EditorView.domEventHandlers({
          paste(event) {
            if (callbacks.current.readOnly) return false
            const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
            if (!files.length) return false
            callbacks.current.onPasteFiles(files)
            return true
          },
        }),
      ],
    })
    const view = new EditorView({ state, parent })
    viewRef.current = view
    editorRef.current = {
      caret: () => view.state.selection.main.head,
      focus: () => view.focus(),
      insertLine: text => view.dispatch({ ...view.state.replaceSelection(Text.of(['', text, ''])), scrollIntoView: true }),
      reveal: (from, to) => view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true }),
      replace: (matches, replacement) => view.dispatch({
        changes: matches.map(match => ({ ...match, insert: replacement })),
        userEvent: 'input.replace',
        annotations: isolateHistory.of('full'),
      }),
    }
    const anchor = Math.min(selection.anchor, state.doc.length)
    const head = Math.min(selection.head ?? anchor, state.doc.length)
    editorRef.current.reveal(anchor, head)
    view.focus()
    return () => {
      editorRef.current = null
      viewRef.current = null
      view.destroy()
    }
  }, [editorRef])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (view && view.lineWrapping !== wrap) {
      view.dispatch({ effects: lineWrapping.reconfigure(wrap ? EditorView.lineWrapping : []), scrollIntoView: view.hasFocus })
    }
  }, [wrap])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyMode.reconfigure([EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly)]),
    })
  }, [props.readOnly])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: searchMarks.of({ matches: props.matches, index: props.matchIndex }) })
  }, [props.matches, props.matchIndex])

  useLayoutEffect(() => { viewRef.current?.requestMeasure() }, [props.scale])

  return <div className="source-editor" ref={host} />
}
