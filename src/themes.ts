export const themes = {
  cloud: '云白',
  obsidian: '深空',
  mist: '雾蓝',
  paper: '暖纸',
  pine: '松绿',
  dusk: '暮紫',
  night: '墨夜',
  system: '跟随系统',
} as const

export type Theme = keyof typeof themes

export const darkThemes = new Set<Theme>(['obsidian', 'night'])

export function isDarkTheme(theme: Theme, prefersDark = false): boolean {
  if (theme === 'system') return prefersDark
  return darkThemes.has(theme)
}

export const seasons = {
  auto: '自动',
  spring: '春 · 樱语',
  summer: '夏 · 晴风',
  autumn: '秋 · 枫金',
  winter: '冬 · 初雪',
  none: '纯净',
} as const

export type Season = keyof typeof seasons
export type ActiveSeason = Exclude<Season, 'auto'>

export const seasonMeta: Record<Exclude<ActiveSeason, 'none'>, { short: string; label: string; tagline: string }> = {
  spring: { short: '春', label: '樱语', tagline: '樱落轻风' },
  summer: { short: '夏', label: '晴风', tagline: '晴空微光' },
  autumn: { short: '秋', label: '枫金', tagline: '枫染流金' },
  winter: { short: '冬', label: '初雪', tagline: '初雪静谧' },
}

export function detectSeason(date = new Date()): Exclude<ActiveSeason, 'none'> {
  const month = date.getMonth() + 1
  if (month >= 3 && month <= 5) return 'spring'
  if (month >= 6 && month <= 8) return 'summer'
  if (month >= 9 && month <= 11) return 'autumn'
  return 'winter'
}

export function resolveSeason(season: Season, date = new Date()): ActiveSeason {
  return season === 'auto' ? detectSeason(date) : season
}

const themeStorageKey = 'znote.theme'
const seasonStorageKey = 'znote.season'

export function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(themeStorageKey)
    if (saved && Object.hasOwn(themes, saved)) return saved as Theme
  } catch { /* The default also works when preferences are unavailable. */ }
  return 'cloud'
}

export function saveTheme(theme: Theme) {
  try { localStorage.setItem(themeStorageKey, theme) }
  catch { /* A read-only preference store still allows a session theme. */ }
}

export function readSeason(): Season {
  try {
    const saved = localStorage.getItem(seasonStorageKey)
    if (saved && Object.hasOwn(seasons, saved)) return saved as Season
  } catch { /* The default also works when preferences are unavailable. */ }
  return 'auto'
}

export function saveSeason(season: Season) {
  try { localStorage.setItem(seasonStorageKey, season) }
  catch { /* A read-only preference store still allows a session season. */ }
}
