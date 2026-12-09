import { common, createLowlight } from 'lowlight'

const engine = createLowlight(common)
const aliases: Record<string, string> = {
  shell: 'bash', zsh: 'bash', jsx: 'javascript', tsx: 'typescript',
  properties: 'ini', mysql: 'sql', postgresql: 'sql', pgsql: 'sql',
  htmlmixed: 'xml', gfm: 'markdown',
}

function grammar(language: string) {
  const label = language.trim().toLowerCase().split(/\s+/)[0]
  return Object.hasOwn(aliases, label) ? aliases[label] : label
}

export const codeLanguages = engine.listLanguages().sort()

export const codeHighlight = {
  listLanguages: () => codeLanguages,
  registered: (language: string) => engine.registered(grammar(language)),
  highlight: (language: string, value: string) => engine.highlight(
    value.length <= 100_000 && engine.registered(grammar(language)) ? grammar(language) : 'plaintext', value,
  ),
  highlightAuto: (value: string) => engine.highlight('plaintext', value),
}
