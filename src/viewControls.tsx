import { Minus, Plus, WrapText } from 'lucide-react'

export type TextWrap = { wrap: boolean; toggleWrap: () => void }
export type ZoomStep = -1 | 0 | 1
export type MediaZoom = { scale: number; zoomBy: (step: ZoomStep) => void }

export const textZoomLimits = { min: 70, max: 200, step: 10 }
export const mediaZoomLimits = {
  pdf: { min: 50, max: 300, step: 25 },
  image: { min: 25, max: 400, step: 25 },
}

export function readTextWrap() {
  try { return localStorage.getItem('znote.text-wrap') !== 'off' }
  catch { return true }
}

export function readTextZoom() {
  try {
    const value = Number(localStorage.getItem('znote.text-zoom'))
    if (value >= textZoomLimits.min && value <= textZoomLimits.max) return value
  } catch { /* Use the default when preferences are unavailable. */ }
  return 100
}

export function saveViewPreferences(wrap: boolean, zoom: number) {
  try {
    localStorage.setItem('znote.text-wrap', wrap ? 'on' : 'off')
    localStorage.setItem('znote.text-zoom', String(zoom))
  } catch { /* Keep the current session's view settings. */ }
}

export function zoomKey(event: KeyboardEvent): ZoomStep | undefined {
  if (event.key === '=' || event.key === '+' || event.code === 'NumpadAdd') return 1
  if (event.key === '-' || event.key === '−' || event.code === 'NumpadSubtract') return -1
  if (event.key === '0' && !event.shiftKey) return 0
}

export function stepZoom(value: number, step: ZoomStep, limits: typeof textZoomLimits) {
  return step === 0 ? 100 : Math.max(limits.min, Math.min(limits.max, value + limits.step * step))
}

export function WrapButton({ wrap, toggleWrap }: TextWrap) {
  return <button type="button" title="自动换行" aria-label="自动换行" aria-pressed={wrap} onClick={toggleWrap}>
    <WrapText size={16} /><span>自动换行</span>
  </button>
}

export function MediaZoomButtons({ scale, zoomBy, kind }: MediaZoom & { kind: keyof typeof mediaZoomLimits }) {
  const percent = Math.round(scale * 100)
  const limits = mediaZoomLimits[kind]
  return <>
    <button aria-label="缩小" title="缩小 ⌘−" disabled={percent <= limits.min} onClick={() => zoomBy(-1)}><Minus size={16} /></button>
    <button title="恢复默认缩放 ⌘0" onClick={() => zoomBy(0)}>{percent}%</button>
    <button aria-label="放大" title="放大 ⌘+" disabled={percent >= limits.max} onClick={() => zoomBy(1)}><Plus size={16} /></button>
  </>
}
