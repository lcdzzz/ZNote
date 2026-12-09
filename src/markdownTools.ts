import { MarkdownManager } from '@tiptap/markdown'
import Underline from '@tiptap/extension-underline'
import { Marked, type marked, type Token, type Tokens } from 'marked'
import { countWords } from './textMetrics'

export function createMarkdownParser() {
  // Tiptap types this as the callable singleton but uses only the parser methods.
  return new Marked() as unknown as typeof marked
}

const markdownSyntax = new MarkdownManager({
  marked: createMarkdownParser(), extensions: [Underline],
}).instance

const frontMatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/

export function markdownPreview(markdown: string) {
  return markdown.replace(frontMatter, '')
}

export function requiresSource(markdown: string) {
  if (frontMatter.test(markdown)) return true
  if (!markdown.includes('<') && !/^\s{0,3}\[[^\]\r\n]+\]:/m.test(markdown)) return false

  const tokens = markdownSyntax.lexer(markdown, { ...markdownSyntax.defaults, gfm: true })
  if (Object.keys(tokens.links).length > 0) return true
  let hasHtml = false
  const inspect = (token: Token) => {
    if (token.type === 'html' && !/^<br\s*\/?>$/i.test(token.raw.trim())) hasHtml = true
    // Marked does not traverse children of Tiptap's custom underline token.
    if (token.type === 'underline' && Array.isArray(token.tokens)) markdownSyntax.walkTokens(token.tokens, inspect)
  }
  markdownSyntax.walkTokens(tokens, inspect)
  return hasHtml
}

function markdownTokenText(token: Token): string {
  switch (token.type) {
    case 'html':
      if (/^<br\s*\/?>$/i.test(token.text.trim())) return ' '
      return token.block ? token.text.replace(/<!--[\s\S]*?-->|<[^>]+>/g, ' ') : ''
    case 'image':
    case 'def':
    case 'checkbox':
      return ''
    case 'br':
    case 'space':
    case 'hr':
      return ' '
    case 'list':
      return token.items.map(markdownTokenText).join(' ')
    case 'table': {
      const { header, rows } = token as Tokens.Table
      return [header, ...rows].flatMap(row =>
        row.map(cell => cell.tokens.map(markdownTokenText).join('')),
      ).join(' ')
    }
    default:
      if ('tokens' in token && Array.isArray(token.tokens)) {
        const separator = token.type === 'list_item' || token.type === 'blockquote' ? ' ' : ''
        return token.tokens.map(markdownTokenText).join(separator)
      }
      return 'text' in token && typeof token.text === 'string' ? token.text : ''
  }
}

export function countMarkdownWords(markdown: string) {
  const tokens = markdownSyntax.lexer(markdownPreview(markdown), { ...markdownSyntax.defaults, gfm: true })
  const text = tokens.map(markdownTokenText).join(' ')
  return countWords(text.replace(/&(?:#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, ' '))
}

export { literalMatches } from './textSearch'
