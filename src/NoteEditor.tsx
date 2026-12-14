import { Extension } from '@tiptap/core'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { codeHighlight, codeLanguages } from './codeHighlight'
import Image from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { Markdown } from '@tiptap/markdown'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type Editor, type NodeViewProps,
} from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import {
  Bold, Braces, Code, Code2, Heading1, Heading2, Heading3, Italic, Link2,
  List, ListChecks, ListOrdered, Minus, Paperclip, Plus, Quote, Redo2, Search, Strikethrough, Table2, Underline as UnderlineIcon, Undo2,
} from 'lucide-react'
import { lazy, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, displayName, toRelativeLink, type Entry, type SearchTarget } from './api'
import { Dialog } from './ui'
import { useFindShortcut } from './documentFind'
import FindBar from './FindBar'
import WordCount from './WordCount'
import { WrapButton, type TextWrap } from './viewControls'
import { noteViewMemory, type ScrollPosition } from './scrollMemory'
import { countMarkdownWords, createMarkdownParser, literalMatches, markdownPreview, requiresSource } from './markdownTools'
import { countWordChunks, countWords } from './textMetrics'
import type { SourceEditorHandle } from './SourceEditor'

type Heading = { id: string; level: number; text: string }
type Props = {
  textWrap: TextWrap
  scale: number
  readOnly?: boolean
  target?: SearchTarget
  path: string
  bytes: Uint8Array
  workbooks: Entry[]
  onChange: (write: () => Uint8Array) => void
  onOutline: (headings: Heading[]) => void
  onError: (error: unknown) => void
  onAttachment: (pending: boolean) => void
  onOpen: (path: string) => void
}
type Match = { from: number; to: number }
const encoder = new TextEncoder()
const finderKey = new PluginKey<DecorationSet>('znoteFind')
const SourceEditor = lazy(() => import('./SourceEditor'))

// Heading IDs are decorations so ProseMirror owns the DOM throughout IME input.
const HeadingAnchors = Extension.create({
  name: 'znoteHeadingAnchors',
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations(state) {
          const anchors: Decoration[] = []
          let index = 0
          state.doc.descendants((node, pos) => {
            if (node.type.name === 'heading') {
              anchors.push(Decoration.node(pos, pos + node.nodeSize, { id: `note-heading-${index++}` }))
            }
          })
          return DecorationSet.create(state.doc, anchors)
        },
      },
    })]
  },
})

const Finder = Extension.create({
  name: 'znoteFind',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: finderKey,
      state: {
        init: () => DecorationSet.empty,
        apply(transaction, previous) {
          return transaction.getMeta(finderKey) ?? previous.map(transaction.mapping, transaction.doc)
        },
      },
      props: { decorations: state => finderKey.getState(state) },
    })]
  },
})

function localImage(path: string) {
  return Image.extend({
    addNodeView() {
      return ReactNodeViewRenderer(function LocalImage({ node }: NodeViewProps) {
        const { src, alt } = node.attrs as { src: string; alt: string | null }
        const [url, setUrl] = useState('')
        const [failed, setFailed] = useState(false)
        useEffect(() => {
          let active = true
          setUrl('')
          setFailed(false)
          Promise.resolve().then(() => {
            if (!src || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) throw new Error('外部图片')
            return api.image(path, decodeURIComponent(src))
          }).then(data => { if (active) setUrl(data) })
            .catch(() => { if (active) setFailed(true) })
          return () => { active = false }
        }, [src])
        return (
          <NodeViewWrapper className="note-image">
            {url
              ? <img src={url} alt={alt ?? ''} onError={() => { setUrl(''); setFailed(true) }} />
              : <span>{failed ? (alt || '图片无法预览') : '正在加载图片…'}</span>}
          </NodeViewWrapper>
        )
      })
    },
  })
}

const HeadingKeys = Extension.create({
  name: 'typoraHeadings',
  addKeyboardShortcuts() {
    return {
      'Mod-0': () => this.editor.commands.setParagraph(),
      'Mod-1': () => this.editor.commands.setHeading({ level: 1 }),
      'Mod-2': () => this.editor.commands.setHeading({ level: 2 }),
      'Mod-3': () => this.editor.commands.setHeading({ level: 3 }),
      'Mod-4': () => this.editor.commands.setHeading({ level: 4 }),
      'Mod-5': () => this.editor.commands.setHeading({ level: 5 }),
      'Mod-6': () => this.editor.commands.setHeading({ level: 6 }),
    }
  },
})

function updateHeadings(editor: Editor): Heading[] {
  const headings: Heading[] = []
  let index = 0
  editor.state.doc.descendants(node => {
    if (node.type.name !== 'heading') return
    const heading = { id: 'note-heading-' + index++, text: node.textContent, level: Number(node.attrs.level) }
    if (heading.text.trim()) headings.push(heading)
  })
  return headings
}

function markMatches(editor: Editor, matches: Match[], current: number) {
  const decorations = matches.map((match, index) => Decoration.inline(
    match.from,
    match.to,
    { class: index === current ? 'find-match current-match' : 'find-match' },
  ))
  editor.view.dispatch(editor.state.tr.setMeta(finderKey, DecorationSet.create(editor.state.doc, decorations)))
}

function getMatches(editor: Editor, query: string) {
  const matches: Match[] = []
  if (!query) return matches
  editor.state.doc.descendants((node, position) => {
    if (!node.isTextblock) return
    const text = node.textBetween(0, node.content.size, undefined, '\ufffc')
    for (const match of literalMatches(text, query)) {
      matches.push({ from: position + 1 + match.from, to: position + 1 + match.to })
    }
    return false
  })
  return matches
}

function decodeLocalLink(link: string) {
  return decodeURIComponent(link.split('#')[0].split('?')[0])
}

function getEditorSelectedChunks(editor: Editor) {
  const { doc, selection } = editor.state
  const ranges = selection.ranges.filter(range => range.$from.pos < range.$to.pos)
  return ranges.length ? ranges.map(range => doc.textBetween(range.$from.pos, range.$to.pos, ' ', ' ')) : undefined
}

export default function NoteEditor(props: Props) {
  const { path } = props
  const original = useMemo(() => new TextDecoder().decode(props.bytes), [props.bytes])
  const originalRequiresSource = useMemo(() => requiresSource(original), [original])
  const savedView = useMemo(() => noteViewMemory.get(path), [path])
  const [source, setSource] = useState(originalRequiresSource || !!savedView?.source)
  const [previewOnly, setPreviewOnly] = useState(originalRequiresSource)
  const visualParser = useMemo(createMarkdownParser, [path])
  const [markdown, setMarkdown] = useState(original)
  const [find, setFind] = useState(false)
  const [query, setQuery] = useState('')
  const [currentMatch, setCurrentMatch] = useState(0)
  const [replacing, setReplacing] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [linkDialog, setLinkDialog] = useState(false)
  const [link, setLink] = useState('')
  const [linkError, setLinkError] = useState('')
  const [workbook, setWorkbook] = useState('')
  const [tableTools, setTableTools] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const sourceEditor = useRef<SourceEditorHandle>(null)
  const noteScrollRef = useRef<HTMLDivElement>(null)
  const restoringVisualScroll = useRef(false)
  const currentText = useRef(original)
  const sourceEdited = useRef(originalRequiresSource)
  const sourceCaret = useRef(savedView?.sourceCaret ?? 0)
  const callbacks = useRef(props)
  callbacks.current = props
  const addingFiles = useRef(false)
  const receiveFiles = useRef<(files: File[]) => void>(() => {})
  const [, redraw] = useState(0)
  const [visualSelection, setVisualSelection] = useState<string[]>()
  const [sourceSelection, setSourceSelection] = useState<string[]>()
  const textForCount = useDeferredValue(currentText.current)
  const selectedForCount = useDeferredValue(source ? sourceSelection : visualSelection)
  const wordCount = useMemo(() => countMarkdownWords(textForCount), [textForCount])
  const selectedWordCount = useMemo(
    () => countWordChunks(selectedForCount, source ? countMarkdownWords : countWords),
    [selectedForCount, source],
  )
  const sourceMatches = useMemo(() => source && find && query
    ? literalMatches(markdown.replace(/\r\n?/g, '\n'), query)
    : [], [source, find, query, markdown])
  const activeSourceMatch = sourceMatches[currentMatch] ?? sourceMatches[0]

  function saveText(text: string) {
    if (text === currentText.current) return
    currentText.current = text
    callbacks.current.onChange(() => encoder.encode(text))
  }

  function updateSource(text: string) {
    setMarkdown(text)
    sourceEdited.current = true
    saveText(text)
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        underline: false,
        codeBlock: false,
        link: { openOnClick: false, autolink: true },
      }),
      CodeBlockLowlight.extend({
        renderMarkdown(node, helpers) {
          const content = helpers.renderChildren(node.content ?? [])
          let longest = 2
          for (const match of content.matchAll(/`+/g)) longest = Math.max(longest, match[0].length)
          const fence = '`'.repeat(longest + 1)
          return `${fence}${node.attrs?.language ?? ''}\n${content}\n${fence}`
        },
      }).configure({ lowlight: codeHighlight }),
      Underline,
      Markdown.configure({ marked: visualParser, markedOptions: { gfm: true } }),
      TableKit.configure({ table: { resizable: false } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      localImage(path),
      Finder,
      HeadingAnchors,
      HeadingKeys,
    ],
    editable: !originalRequiresSource && !props.readOnly,
    content: originalRequiresSource ? '' : original,
    contentType: 'markdown',
    editorProps: {
      attributes: { 'aria-label': 'Markdown 正文', spellcheck: 'false', class: 'markdown-body', 'data-editor-focus': '' },
      handlePaste(_view, event) {
        const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
        if (!files.length) return false
        event.preventDefault()
        receiveFiles.current(files)
        return true
      },
    },
    onCreate: ({ editor }) => { callbacks.current.onOutline(updateHeadings(editor)) },
    onUpdate: ({ editor, transaction }) => {
      if (!editor.isEditable || !transaction.docChanged) return
      saveText(editor.getMarkdown())
      callbacks.current.onOutline(updateHeadings(editor))
      setVisualSelection(getEditorSelectedChunks(editor))
      redraw(value => value + 1)
    },
    onSelectionUpdate: ({ editor }) => {
      setVisualSelection(getEditorSelectedChunks(editor))
      redraw(value => value + 1)
    },
  }, [path])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setEditable(!props.readOnly && !previewOnly && !source, false)
    if (props.readOnly) setTableTools(false)
  }, [editor, props.readOnly, previewOnly, source])

  useEffect(() => {
    if (!editor || originalRequiresSource) return
    const frame = requestAnimationFrame(() => editor.commands.focus('start', { scrollIntoView: false }))
    return () => cancelAnimationFrame(frame)
  }, [editor, originalRequiresSource])

  receiveFiles.current = (files: File[]) => {
    if (!editor || callbacks.current.readOnly || (!source && previewOnly) || !files.length || addingFiles.current) return
    addingFiles.current = true
    callbacks.current.onAttachment(true)
    void (async () => {
      for (const file of files) {
        if (file.size > 30 * 1024 * 1024) throw new Error('单个附件暂时支持 30 MB 以内的文件。')
        const url = await api.attachment(path, file)
        const isImage = /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(url)
        const label = (file.name || '截图').replace(/[\[\]\n]/g, '')
        if (source) {
          sourceEditor.current?.insertLine(`${isImage ? '!' : ''}[${label}](${url})`)
        } else if (!editor.isDestroyed) {
          if (isImage) editor.chain().focus().setImage({ src: url, alt: label }).run()
          else editor.chain().focus().insertContent({
            type: 'text',
            text: label,
            marks: [{ type: 'link', attrs: { href: url } }],
          }).run()
        }
      }
    })().catch(callbacks.current.onError).finally(() => {
      addingFiles.current = false
      callbacks.current.onAttachment(false)
    })
  }

  useEffect(() => {
    if (!editor || source || props.target) return
    const saved = noteViewMemory.get(path)?.visual
    const container = noteScrollRef.current
    if (!saved || !container) return
    restoringVisualScroll.current = true
    container.scrollTop = saved.top
    container.scrollLeft = saved.left
    let frame2 = 0
    const frame1 = requestAnimationFrame(() => {
      if (restoringVisualScroll.current) {
        container.scrollTop = saved.top
        container.scrollLeft = saved.left
      }
      frame2 = requestAnimationFrame(() => {
        if (restoringVisualScroll.current) {
          container.scrollTop = saved.top
          container.scrollLeft = saved.left
        }
        restoringVisualScroll.current = false
      })
    })
    return () => {
      cancelAnimationFrame(frame1)
      cancelAnimationFrame(frame2)
      restoringVisualScroll.current = false
    }
  }, [editor, source, path, props.target])

  function rememberNoteView(patch: Partial<{ source: boolean; visual: ScrollPosition; sourceScroll: ScrollPosition; sourceCaret: number }>) {
    noteViewMemory.set(path, { ...noteViewMemory.get(path), ...patch })
  }

  function switchSource(next = !source) {
    if (!editor || source === next || addingFiles.current) return
    setCurrentMatch(0)
    setTableTools(false)
    setSource(next)
    rememberNoteView({ source: next })
    if (next) {
      editor.setEditable(false, false)
      setMarkdown(currentText.current)
      setSourceSelection(undefined)
      callbacks.current.onOutline([])
      return
    }

    sourceCaret.current = sourceEditor.current?.caret() ?? sourceCaret.current
    rememberNoteView({ sourceCaret: sourceCaret.current })
    const text = currentText.current
    let readOnly = requiresSource(text)
    if (sourceEdited.current) {
      try {
        editor.commands.setContent(readOnly ? markdownPreview(text) : text, { contentType: 'markdown', emitUpdate: false })
        sourceEdited.current = false
      } catch {
        readOnly = true
        editor.commands.setContent({
          type: 'doc',
          content: [{ type: 'codeBlock', ...(text ? { content: [{ type: 'text', text }] } : {}) }],
        }, { emitUpdate: false })
      }
    }
    setPreviewOnly(readOnly)
    if (readOnly) setReplacing(false)
    editor.setEditable(!readOnly && !props.readOnly, false)
    setSourceSelection(undefined)
    setVisualSelection(getEditorSelectedChunks(editor))
    requestAnimationFrame(() => {
      callbacks.current.onOutline(updateHeadings(editor))
      if (!readOnly) editor.commands.focus(undefined, { scrollIntoView: false })
    })
  }

  const matches = find && query && editor ? (source ? sourceMatches : getMatches(editor, query)) : []
  const index = Math.min(currentMatch, Math.max(0, matches.length - 1))
  const { from, to } = matches[index] ?? {}

  useEffect(() => {
    if (!editor) return
    const refresh = () => {
      const visible = find && !source ? getMatches(editor, query) : []
      markMatches(editor, visible, Math.min(currentMatch, visible.length - 1))
    }
    refresh()
  }, [editor, find, query, currentMatch, source, markdown, editor?.state.doc])

  useEffect(() => {
    if (!editor || from === undefined || to === undefined) return
    const frame = requestAnimationFrame(() => {
      if (source) sourceEditor.current?.reveal(from, to)
      else editor.view.dom.querySelector('.current-match')?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, from, to, source, props.target])

  useEffect(() => {
    if (!editor || props.target?.location.kind !== 'text') return
    const keyword = props.target.query
    if (!source && !getMatches(editor, keyword).length && literalMatches(currentText.current, keyword).length) {
      switchSource(true)
    }
    setFind(true)
    setReplacing(false)
    setQuery(keyword)
    setCurrentMatch(0)
  }, [editor, props.target])

  function closeFind() {
    setFind(false)
    if (source) sourceEditor.current?.focus()
    else if (editor) {
      const match = matches[index]
      if (match) editor.commands.setTextSelection(match)
      editor.commands.focus(undefined, { scrollIntoView: false })
    }
  }

  function nextMatch(step: number) {
    if (matches.length) setCurrentMatch((index + step + matches.length) % matches.length)
  }

  function replaceMatches(all: boolean) {
    if (!editor || (!source && previewOnly) || !matches.length) return
    const selection = all ? matches : [matches[index]]
    if (source) sourceEditor.current?.replace(selection, replacement)
    else {
      const transaction = editor.state.tr
      for (const { from, to } of [...selection].reverse()) transaction.insertText(replacement, from, to)
      editor.view.dispatch(closeHistory(transaction))
    }
    const repeated = literalMatches(replacement, query).length
    setCurrentMatch(all || index === matches.length - 1 ? 0 : index + repeated)
  }

  function startFind(replace = false) {
    if (replace && !source && previewOnly) switchSource(true)
    setFind(true)
    setReplacing(replace)
    requestAnimationFrame(() => {
      const field = replace && query ? input.current?.closest('.document-find')?.querySelector<HTMLInputElement>('[aria-label="替换为"]') : input.current
      field?.focus()
      field?.select()
    })
  }

  useFindShortcut(startFind)

  function openLinkDialog() {
    if (source || previewOnly || !editor) return
    setLink(editor.getAttributes('link').href ?? '')
    setWorkbook('')
    setLinkError('')
    setLinkDialog(true)
  }

  const listen = useRef<(event: KeyboardEvent) => void>(() => {})
  listen.current = event => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || linkDialog || event.isComposing || document.querySelector('dialog[open]')) return
    if (event.altKey) {
      if (!editor || source || previewOnly) return
      const commands: Record<string, () => boolean> = {
        KeyC: () => editor.chain().focus().toggleCodeBlock().run(),
        KeyT: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
        KeyQ: () => editor.chain().focus().toggleBlockquote().run(),
        KeyO: () => editor.chain().focus().toggleOrderedList().run(),
        KeyU: () => editor.chain().focus().toggleBulletList().run(),
      }
      const command = commands[event.code]
      if (command) {
        event.preventDefault()
        command()
      }
      return
    }
    if (event.code === 'Slash' || event.key === '/') {
      // CodeMirror also binds Cmd+/ to toggle comments.
      event.preventDefault()
      event.stopPropagation()
      switchSource()
      return
    }
    if (event.key.toLowerCase() === 'k' && !source) { event.preventDefault(); openLinkDialog() }
  }
  useEffect(() => {
    const handler = (event: KeyboardEvent) => listen.current(event)
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [])

  function applyLink(event: FormEvent) {
    event.preventDefault()
    if (!editor) return
    const href = workbook ? toRelativeLink(path, workbook) : link.trim()
    if (/^(?!https?:|mailto:)[a-z][a-z0-9+.-]*:/i.test(href)) {
      setLinkError('链接须使用 HTTPS、电子邮件地址或笔记库内的相对路径。')
      return
    }
    if (!href) editor.chain().focus().extendMarkRange('link').unsetLink().run()
    else if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({
        type: 'text',
        text: workbook ? displayName(workbook) : href,
        marks: [{ type: 'link', attrs: { href } }],
      }).run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    }
    setLinkDialog(false)
  }

  if (!editor) return <div className="center-state">正在加载编辑器…</div>
  const chain = () => editor.chain().focus()
  return (
    <section className="editor-pane">
      <div className="editor-toolbar" role="toolbar" aria-label="Markdown 工具栏">
        {!source && !previewOnly && !props.readOnly && <>
          <button title="撤销 ⌘Z" aria-label="撤销" onClick={() => chain().undo().run()}><Undo2 size={16} /></button>
          <button title="重做 ⌘⇧Z" aria-label="重做" onClick={() => chain().redo().run()}><Redo2 size={16} /></button>
          <i />
          <button title="一级标题 ⌘1" aria-label="一级标题" aria-pressed={editor.isActive('heading', { level: 1 })} onClick={() => chain().toggleHeading({ level: 1 }).run()}><Heading1 size={16} /></button>
          <button title="二级标题 ⌘2" aria-label="二级标题" aria-pressed={editor.isActive('heading', { level: 2 })} onClick={() => chain().toggleHeading({ level: 2 }).run()}><Heading2 size={16} /></button>
          <button title="三级标题 ⌘3" aria-label="三级标题" aria-pressed={editor.isActive('heading', { level: 3 })} onClick={() => chain().toggleHeading({ level: 3 }).run()}><Heading3 size={16} /></button>
          <i />
          <button title="加粗 ⌘B" aria-label="加粗" aria-pressed={editor.isActive('bold')} onClick={() => chain().toggleBold().run()}><Bold size={15} /></button>
          <button title="斜体 ⌘I" aria-label="斜体" aria-pressed={editor.isActive('italic')} onClick={() => chain().toggleItalic().run()}><Italic size={15} /></button>
          <button title="下划线 ⌘U" aria-label="下划线" aria-pressed={editor.isActive('underline')} onClick={() => chain().toggleUnderline().run()}><UnderlineIcon size={15} /></button>
          <button title="删除线" aria-label="删除线" aria-pressed={editor.isActive('strike')} onClick={() => chain().toggleStrike().run()}><Strikethrough size={15} /></button>
          <button title="行内代码" aria-label="行内代码" aria-pressed={editor.isActive('code')} onClick={() => chain().toggleCode().run()}><Code size={15} /></button>
          <i />
          <button title="无序列表 ⌘⌥U" aria-label="无序列表" aria-pressed={editor.isActive('bulletList')} onClick={() => chain().toggleBulletList().run()}><List size={16} /></button>
          <button title="有序列表 ⌘⌥O" aria-label="有序列表" aria-pressed={editor.isActive('orderedList')} onClick={() => chain().toggleOrderedList().run()}><ListOrdered size={16} /></button>
          <button title="待办列表" aria-label="待办列表" aria-pressed={editor.isActive('taskList')} onClick={() => chain().toggleTaskList().run()}><ListChecks size={16} /></button>
          <button title="引用 ⌘⌥Q" aria-label="引用" aria-pressed={editor.isActive('blockquote')} onClick={() => chain().toggleBlockquote().run()}><Quote size={15} /></button>
          <button title="代码块 ⌘⌥C" aria-label="代码块" aria-pressed={editor.isActive('codeBlock')} onClick={() => chain().toggleCodeBlock().run()}><Code2 size={16} /></button>
          <button title="分隔线" aria-label="分隔线" onClick={() => chain().setHorizontalRule().run()}><Minus size={15} /></button>
          {editor.isActive('codeBlock') && <select className="code-language" aria-label="代码块语言"
            value={editor.getAttributes('codeBlock').language ?? ''}
            onChange={event => chain().updateAttributes('codeBlock', { language: event.target.value || null }).run()}>
            <option value="">纯文本</option>
            {editor.getAttributes('codeBlock').language && !codeLanguages.includes(editor.getAttributes('codeBlock').language) &&
              <option>{editor.getAttributes('codeBlock').language}</option>}
            {codeLanguages.map(language => <option key={language}>{language}</option>)}
          </select>}
          <i />
          <div className="tool-menu">
            <button title="表格 ⌘⌥T" aria-label="表格" onClick={() => {
              if (!editor.isActive('table')) chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              else setTableTools(open => !open)
            }}><Table2 size={17} /></button>
            {tableTools && editor.isActive('table') && <div className="popover">
              <button onClick={() => { chain().addRowAfter().run(); setTableTools(false) }}><Plus size={14} /> 插入一行</button>
              <button onClick={() => { chain().addColumnAfter().run(); setTableTools(false) }}><Plus size={14} /> 插入一列</button>
              <button onClick={() => { chain().deleteRow().run(); setTableTools(false) }}>删除当前行</button>
              <button onClick={() => { chain().deleteColumn().run(); setTableTools(false) }}>删除当前列</button>
              <button onClick={() => { chain().deleteTable().run(); setTableTools(false) }}>删除表格</button>
            </div>}
          </div>
          <button title="插入链接 ⌘K" aria-label="插入链接" onClick={openLinkDialog}><Link2 size={17} /></button>
        </>}
        {(source || !previewOnly) && !props.readOnly && <button title="插入附件" aria-label="插入附件" onClick={() => filePicker.current?.click()}><Paperclip size={17} /></button>}
        <input ref={filePicker} type="file" hidden multiple onChange={event => {
          receiveFiles.current(Array.from(event.currentTarget.files ?? []))
          event.currentTarget.value = ''
        }} />
        {props.readOnly && <span className="toolbar-readonly-hint" title="只读模式 · 点击顶部「只读」标签可切换回可编辑">只读模式 · 点击顶部标签可切换</span>}
        <div className="toolbar-space" />
        <WrapButton {...props.textWrap} />
        <button title="查找当前笔记 ⌘F" aria-label="查找当前笔记" onClick={() => startFind()}><Search size={17} /></button>
        <div className="markdown-mode" role="group" aria-label="Markdown 编辑模式">
          <button title="切换到可视模式 ⌘/" aria-label="可视模式" aria-pressed={!source} onClick={() => switchSource(false)}>可视</button>
          <button title="切换到源码模式 ⌘/" aria-label="源码模式" aria-pressed={source} onClick={() => switchSource(true)}><Braces size={16} />源码</button>
        </div>
      </div>
      {find && <FindBar input={input} query={query} index={index} count={matches.length}
        onChange={value => { setQuery(value); setCurrentMatch(0) }}
        onNext={nextMatch} onClose={closeFind}
        replacement={replacing && !props.readOnly && (source || !previewOnly) ? {
          value: replacement, canReplace: matches.length > 0, canReplaceAll: matches.length > 0,
          onChange: setReplacement, onReplace: replaceMatches,
        } : undefined} />}
      <div ref={noteScrollRef} className={source ? 'note-scroll source-workspace' : 'note-scroll'} data-wrap={props.textWrap.wrap}
        onScroll={event => {
          if (source || restoringVisualScroll.current) return
          const el = event.currentTarget
          if (el.clientHeight > 0) rememberNoteView({ visual: { top: el.scrollTop, left: el.scrollLeft } })
        }}
        onWheel={() => { restoringVisualScroll.current = false }}
        onDragOver={event => {
        if (!props.readOnly && (source || !previewOnly) && event.dataTransfer.types.includes('Files')) event.preventDefault()
      }} onDrop={event => {
        if (props.readOnly) return
        const files = Array.from(event.dataTransfer.files)
        if (files.length) { event.preventDefault(); receiveFiles.current(files) }
      }}>
        <div className={source ? 'note-page source-page' : 'note-page'}>
          {!source && !props.readOnly && previewOnly && <p className="source-hint">可视预览 · 切换到「源码」可编辑并保留原有格式。</p>}
          {source && <SourceEditor matches={sourceMatches} matchIndex={index} text={markdown} wrap={props.textWrap.wrap} readOnly={props.readOnly} scale={props.scale} editorRef={sourceEditor}
            selection={activeSourceMatch ? { anchor: activeSourceMatch.from, head: activeSourceMatch.to } : { anchor: sourceCaret.current }}
            initialScroll={activeSourceMatch || props.target ? undefined : noteViewMemory.get(path)?.sourceScroll}
            onScrollChange={pos => rememberNoteView({ sourceScroll: pos, sourceCaret: sourceEditor.current?.caret() ?? sourceCaret.current })}
            onChange={updateSource} onSelectionChange={setSourceSelection} onPasteFiles={receiveFiles.current} />}
          <div hidden={source} onClick={event => {
            const anchor = (event.target as HTMLElement).closest('a')
            if (!anchor) return
            event.preventDefault()
            const href = anchor.getAttribute('href') ?? ''
            if (!href || /^\w+:/.test(href) || href.startsWith('//')) {
              if (/^(https?:\/\/|mailto:)/i.test(href)) void api.openExternal(href).catch(callbacks.current.onError)
              return
            }
            if (href.startsWith('#')) {
              const title = decodeURIComponent(href.slice(1))
              const heading = updateHeadings(editor).find(heading => heading.text === title || heading.text.toLowerCase().replace(/\s+/g, '-') === title)
              if (heading) document.getElementById(heading.id)?.scrollIntoView({ behavior: 'smooth' })
              return
            }
            Promise.resolve().then(() => api.openLink(path, decodeLocalLink(href)))
              .then(file => { if (file) callbacks.current.onOpen(file) })
              .catch(callbacks.current.onError)
          }}>
            <EditorContent editor={editor} />
          </div>
        </div>
      </div>
      <WordCount count={wordCount} selected={selectedWordCount} />
      {linkDialog && <Dialog title="插入链接" error={linkError} onClose={() => setLinkDialog(false)} onSubmit={applyLink}>
        <label className="field">链接<input autoFocus value={link} onChange={event => { setLink(event.target.value); setWorkbook(''); setLinkError('') }} placeholder="输入地址或相对路径" /></label>
        {props.workbooks.length > 0 && <label className="field">或选择笔记库里的表格
          <select value={workbook} onChange={event => { setWorkbook(event.target.value); setLinkError('') }}>
            <option value="">选择表格</option>
            {props.workbooks.map(entry => <option value={entry.path} key={entry.path}>{entry.path}</option>)}
          </select>
        </label>}
        <div className="dialog-actions"><button type="button" className="secondary" onClick={() => setLinkDialog(false)}>取消</button><button className="primary">应用</button></div>
      </Dialog>}
    </section>
  )
}
