import { type ViewUpdate } from '@codemirror/view'

export function preserveTextEndings(original: string) {
  const endings = original.match(/\r\n|\r|\n/g) ?? []
  const preferred = endings[0] ?? '\n'
  return (update: ViewUpdate) => {
    const changed: { start: number; end: number; inserted: number }[] = []
    update.changes.iterChanges((from, to, _start, _end, inserted) => {
      changed.push({ start: update.startState.doc.lineAt(from).number - 1,
        end: update.startState.doc.lineAt(to).number - 1, inserted: inserted.lines - 1 })
    })
    for (const { start, end, inserted } of changed.reverse()) {
      const previous = endings.slice(start, end)
      endings.splice(start, end - start, ...Array.from({ length: inserted }, (_, index) => previous[index] ?? preferred))
    }
    return update.state.doc.toJSON().map((line, index) => line + (endings[index] ?? '')).join('')
  }
}
