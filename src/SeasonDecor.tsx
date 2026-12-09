import { Flower2, Leaf, Snowflake, Sparkles, Sun } from 'lucide-react'
import type { ActiveSeason, Season } from './themes'

export function SeasonIcon({ season, size = 13 }: { season: Season | ActiveSeason; size?: number }) {
  switch (season) {
    case 'spring':
      return <Flower2 size={size} strokeWidth={2} aria-hidden="true" />
    case 'summer':
      return <Sun size={size} strokeWidth={2} aria-hidden="true" />
    case 'autumn':
      return <Leaf size={size} strokeWidth={2} aria-hidden="true" />
    case 'winter':
      return <Snowflake size={size} strokeWidth={2} aria-hidden="true" />
    case 'auto':
      return <Sparkles size={size} strokeWidth={2} aria-hidden="true" />
    default:
      return null
  }
}

const sidebarParticles = [
  { left: '12%', delay: '-2s', duration: '14s', size: 6 },
  { left: '34%', delay: '-7s', duration: '17s', size: 5 },
  { left: '58%', delay: '-4s', duration: '15s', size: 7 },
  { left: '78%', delay: '-10s', duration: '18s', size: 5 },
  { left: '90%', delay: '-1s', duration: '16s', size: 6 },
]

const heroParticles = [
  { left: '8%', delay: '-3s', duration: '16s', size: 7 },
  { left: '22%', delay: '-9s', duration: '19s', size: 5 },
  { left: '41%', delay: '-5s', duration: '17s', size: 6 },
  { left: '63%', delay: '-12s', duration: '20s', size: 7 },
  { left: '79%', delay: '-2s', duration: '15s', size: 5 },
  { left: '92%', delay: '-8s', duration: '18s', size: 6 },
]

export function SeasonAmbient({ season, variant }: {
  season: ActiveSeason
  variant: 'sidebar' | 'hero'
}) {
  if (season === 'none') return null
  const items = variant === 'sidebar' ? sidebarParticles : heroParticles
  return (
    <div className={`season-ambient season-ambient-${variant}`} data-season={season} aria-hidden="true">
      {items.map((item, idx) => (
        <span
          key={idx}
          className="season-particle"
          style={{
            left: item.left,
            animationDelay: item.delay,
            animationDuration: item.duration,
            width: `${item.size}px`,
            height: `${item.size}px`,
          }}
        />
      ))}
    </div>
  )
}
