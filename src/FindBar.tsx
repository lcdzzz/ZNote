import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { type RefObject } from 'react'

export default function FindBar({ input, query, index, count, onChange, onNext, onClose, replacement }: {
  input: RefObject<HTMLInputElement | null>
  query: string
  index: number
  count: number
  onChange: (query: string) => void
  onNext: (step: number) => void
  onClose: () => void
  replacement?: {
    value: string
    canReplace: boolean
    canReplaceAll: boolean
    onChange: (value: string) => void
    onReplace: (all: boolean) => void
  }
}) {
  return <div className="document-find" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); onClose() }
  }}>
    <div className="find-bar">
      <Search size={16} />
      <input ref={input} aria-label="查找内容" placeholder="查找内容" value={query}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            onNext(event.shiftKey ? -1 : 1)
          }
        }} />
      <span role="status">{count ? `${index + 1} / ${count} 处` : query ? '0 处匹配' : '0 处'}</span>
      <button type="button" className="icon-button" aria-label="上一处" disabled={!count} onClick={() => onNext(-1)}><ChevronUp size={16} /></button>
      <button type="button" className="icon-button" aria-label="下一处" disabled={!count} onClick={() => onNext(1)}><ChevronDown size={16} /></button>
      <button type="button" className="icon-button" aria-label="关闭查找" onClick={onClose}><X size={16} /></button>
    </div>
    {replacement && <div className="find-bar replace-bar">
      <input aria-label="替换为" placeholder="替换为（留空可删除关键词）" value={replacement.value}
        onChange={event => replacement.onChange(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229 && replacement.canReplace) {
            event.preventDefault()
            replacement.onReplace(false)
          }
        }} />
      <button type="button" className="secondary" disabled={!replacement.canReplace} onClick={() => replacement.onReplace(false)}>替换</button>
      <button type="button" className="secondary" disabled={!replacement.canReplaceAll} onClick={() => replacement.onReplace(true)}>全部替换</button>
    </div>}
  </div>
}
