import { Check } from 'lucide-react'
import { Dialog } from './ui'
import { SeasonIcon } from './SeasonDecor'
import {
  seasons,
  seasonMeta,
  themes,
  type ActiveSeason,
  type Season,
  type Theme,
} from './themes'

export default function ThemePicker({
  value,
  onChange,
  season,
  resolvedSeason,
  onSeasonChange,
  onClose,
}: {
  value: Theme
  onChange: (theme: Theme) => void
  season: Season
  resolvedSeason: ActiveSeason
  onSeasonChange: (season: Season) => void
  onClose: () => void
}) {
  const autoHint = resolvedSeason !== 'none' ? `当前：${seasonMeta[resolvedSeason].short} · ${seasonMeta[resolvedSeason].label}` : ''

  return <Dialog title="外观与季节氛围" onClose={onClose}>
    <div className="theme-section-label">主题风格</div>
    <fieldset className="theme-options" aria-label="选择主题">
      {(Object.keys(themes) as Theme[]).map(theme => (
        <label className="theme-choice" key={theme}>
          <input type="radio" name="theme" value={theme} checked={value === theme}
            onChange={() => onChange(theme)} autoFocus={value === theme} />
          <span className="theme-card">
            <span className="theme-preview" data-swatch={theme} aria-hidden="true">
              <span className="theme-preview-rail"><i /><i /></span>
              <span className="theme-preview-page"><i /><i /></span>
            </span>
            <span className="theme-name">{themes[theme]}<Check className="theme-check" size={15} aria-hidden="true" /></span>
          </span>
        </label>
      ))}
    </fieldset>

    <div className="theme-section-divider" />
    <div className="theme-section-header">
      <span className="theme-section-label">季节点缀</span>
      {season === 'auto' && autoHint && <span className="theme-section-hint">{autoHint}</span>}
    </div>
    <fieldset className="season-options" aria-label="选择季节点缀">
      {(Object.keys(seasons) as Season[]).map(item => (
        <label className="season-choice" key={item}>
          <input type="radio" name="season" value={item} checked={season === item}
            onChange={() => onSeasonChange(item)} />
          <span className="season-pill-card" data-season-option={item}>
            <span className="season-pill-dot" aria-hidden="true">
              {item === 'none' ? <span className="season-none-dot" /> : <SeasonIcon season={item} size={13} />}
            </span>
            <span>{seasons[item]}</span>
          </span>
        </label>
      ))}
    </fieldset>

    <div className="dialog-actions"><button type="button" className="primary" onClick={onClose}>完成</button></div>
  </Dialog>
}
