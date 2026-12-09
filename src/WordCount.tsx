const countFormat = new Intl.NumberFormat('zh-CN')

export default function WordCount({ count, selected }: { count: number; selected?: number }) {
  const minutes = count > 0 ? Math.max(1, Math.ceil(count / 350)) : 0
  return (
    <div className="word-count" title="汉字逐字，英文和数字按词统计，标点和空白不计">
      {selected !== undefined && <>
        <span>选中 {countFormat.format(selected)} 字</span>
        <span className="word-count-sep" aria-hidden="true">·</span>
      </>}
      <span>{countFormat.format(count)} 字</span>
      {minutes > 0 && <>
        <span className="word-count-sep" aria-hidden="true">·</span>
        <span>约 {minutes} 分钟阅读</span>
      </>}
    </div>
  )
}
