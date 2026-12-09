const word = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}]\p{M}*)+(?:['’](?:(?!\p{Script=Han})[\p{L}\p{N}]\p{M}*)+)*/gu

export function countWords(text: string) {
  let count = 0
  for (const _match of text.matchAll(word)) count++
  return count
}

type SelectionState = {
  selection: { ranges: readonly { empty: boolean; from: number; to: number }[] }
  sliceDoc: (from: number, to: number) => string
}

export function getSelectedChunks(state: SelectionState) {
  const ranges = state.selection.ranges.filter(range => !range.empty)
  return ranges.length ? ranges.map(range => state.sliceDoc(range.from, range.to)) : undefined
}

export function countWordChunks(chunks: string[] | undefined, counter: (text: string) => number = countWords) {
  return chunks?.reduce((total, chunk) => total + counter(chunk), 0)
}
