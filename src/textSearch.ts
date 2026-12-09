export function literalPattern(query: string, global = true) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(escaped, global ? 'giu' : 'iu')
}

export function literalMatches(text: string, query: string) {
  if (!query) return []
  return Array.from(text.matchAll(literalPattern(query)), match => ({
    from: match.index,
    to: match.index + match[0].length,
  }))
}
