import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
after(() => vite.close())
const { requiresSource, literalMatches, countMarkdownWords } = await vite.ssrLoadModule('/src/markdownTools.ts')
const { getSelectedChunks, countWordChunks } = await vite.ssrLoadModule('/src/textMetrics.ts')

test('unsupported HTML, front matter and reference definitions keep source editing', () => {
  for (const document of [
    '行内 <u><span style="color: red">资料</span></u>。',
    '行内 <u class="original">资料</u>。',
    '行内 <u>缺少闭合。',
    '行内 <u><u>嵌套</u></u>。',
    '行内 <span style="color: red">资料</span>。',
    '---\ntitle: 最新记录\n---\n\n## 正文',
    '[手册][guide]\n\n[guide]: ./guide.md',
    '[^1]: 参考内容。',
    '> 内嵌 <kbd>⌘</kbd>。',
  ]) assert.equal(requiresSource(document), true, document)
})

test('code examples and ordinary links still use the visual editor', () => {
  for (const document of [
    '行内 <u>下划线</u>。',
    '行内 **<u>下划线</u>**。',
    '| 一列 |\n| --- |\n| <u>表格内容</u> |',
    '样例 `<u>内容</u>`。',
    '```html\n<u>下划线</u>\n```',
    '```md\n[guide]: ./guide.md\n```',
    '<https://example.org>',
    '## 写在前面\n\n[手册](./guide.md)',
    '| 项目 |\n| --- |\n| 第一行<br>第二行 |',
  ]) assert.equal(requiresSource(document), false, document)
})

test('literal search preserves source offsets and treats regex punctuation as text', () => {
  assert.deepEqual(literalMatches('İ 关键词 关键词', '关键词'), [{ from: 2, to: 5 }, { from: 6, to: 9 }])
  assert.deepEqual(literalMatches('a+b A+B stuff', 'a+b'), [{ from: 0, to: 3 }, { from: 4, to: 7 }])
})

test('word count follows visible Markdown text across formats and scripts', () => {
  const document = [
    '---', 'title: ignored metadata', '---', '', '# 标题', '',
    '中文 hello-world 42。', '', '[引用][ref] 和 **<u>重点</u>**。', '',
    '| 表 |', '| --- |', '| one<br>two |', '',
    '[ref]: https://example.com/long-link',
  ].join('\n')
  assert.equal(countMarkdownWords(document), 15)
  assert.equal(countMarkdownWords(''), 0)
})

test('selection word count aggregates non-empty ranges and ignores empty cursor', () => {
  const doc = '你好 world，测试 123。'
  const sliceDoc = (from, to) => doc.slice(from, to)
  assert.equal(getSelectedChunks({ selection: { ranges: [{ empty: true, from: 2, to: 2 }] }, sliceDoc }), undefined)
  assert.equal(countWordChunks(undefined), undefined)
  const chunks = getSelectedChunks({
    selection: { ranges: [{ empty: false, from: 0, to: 8 }, { empty: false, from: 9, to: 15 }] },
    sliceDoc,
  })
  assert.deepEqual(chunks, ['你好 world', '测试 123'])
  assert.equal(countWordChunks(chunks), 6)
  assert.equal(countWordChunks(chunks, countMarkdownWords), 6)
})
