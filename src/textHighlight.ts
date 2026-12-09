import { HighlightStyle, LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { tags } from '@lezer/highlight'

const logLanguage = LanguageDescription.of({
  name: 'Log',
  extensions: ['log'],
  support: new LanguageSupport(StreamLanguage.define({
    token(stream) {
      if (stream.eatSpace()) return null
      if (stream.match(/^(?:ERROR|FATAL|SEVERE)\b/i)) return 'invalid'
      if (stream.match(/^(?:WARN|WARNING)\b/i)) return 'atom'
      if (stream.match(/^(?:INFO|DEBUG|TRACE)\b/i)) return 'keyword'
      if (stream.match(/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)?/)) return 'number'
      stream.next()
      stream.eatWhile(/[^\s]/)
      return null
    },
  })),
})

export const editorLanguages = [...languages, logLanguage]

export const syntaxStyles = [
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.modifier], color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--syntax-number)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.namespace], color: 'var(--syntax-type)' },
  { tag: [tags.propertyName, tags.attributeName, tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syntax-name)' },
  { tag: tags.invalid, color: 'var(--danger-text, #b33642)' },
]

export const textHighlight = HighlightStyle.define(syntaxStyles)
