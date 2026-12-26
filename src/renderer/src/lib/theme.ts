// Theme registry: every theme's id, its display label in App Settings and the
// shell layout variant it drives. Token values live in the theme CSS files
// (themes/*.css); this record is the single source of truth for membership.
//
// Layout variants (App.tsx consumes the flag, the CSS files never do):
// - `attached`: panels fill the window edge to edge under the title bar strip.
// - `floating`: the title bar strip stays (without its hairline), the left
//   panel floats detached with rounded corners and the center content below
//   the tab strip sits in a rounded frame with the tabs attached to its top.
//
// A `hidden` theme keeps its files but is not offered and never renders; a
// saved choice of it shows the default theme and stays in storage.
export const THEMES = {
  'nekode-midnight': { label: 'NeKode Midnight', layout: 'floating', hidden: false },
  'nekode-flat': { label: 'NeKode Flat', layout: 'attached', hidden: true },
  'nekode-float': { label: 'NeKode Float', layout: 'floating', hidden: true },
} as const

export type ThemeId = keyof typeof THEMES
export type ThemeLayout = (typeof THEMES)[ThemeId]['layout']

const ALL_THEME_IDS = Object.keys(THEMES) as ThemeId[]

/** The themes the user can choose, in registry order. */
export const THEME_IDS = ALL_THEME_IDS.filter((id) => !THEMES[id].hidden)

export const DEFAULT_THEME_ID: ThemeId = 'nekode-midnight'

// Stored ids of renamed themes, so a saved choice survives the rename.
const RENAMED_THEME_IDS: Readonly<Record<string, ThemeId>> = {
  'nekode-float-v2': 'nekode-float',
  default: 'nekode-flat',
}

// NeKode Flat has no override file: it is the base tokens in themes/default.css.
export const BASE_THEME_ID: ThemeId = 'nekode-flat'

export const THEME_STORAGE_KEY = 'nekode.theme.v1'
export const QUICK_THEME_SWITCH_STORAGE_KEY = 'nekode.quickThemeSwitch.v1'

export function isThemeId(value: string | null): value is ThemeId {
  return THEME_IDS.some((theme) => theme === value)
}

// Missing, unknown and hidden stored ids resolve to the default theme.
export function resolveStoredThemeId(stored: string | null): ThemeId {
  if (isThemeId(stored)) return stored
  if (stored !== null && Object.hasOwn(RENAMED_THEME_IDS, stored)) {
    const renamed = RENAMED_THEME_IDS[stored]
    if (isThemeId(renamed)) return renamed
  }
  return DEFAULT_THEME_ID
}

export function nextThemeId(current: ThemeId): ThemeId {
  const index = THEME_IDS.indexOf(current)
  if (index === -1) return THEME_IDS[0]
  return THEME_IDS[(index + 1) % THEME_IDS.length]
}
