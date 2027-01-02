import type React from 'react'
import { createContext, useContext } from 'react'
import { Icon, type LucideIcon } from '../../lib/icons'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { glyphs } from '../settings/SettingsIcon'

const MidnightTasks = createContext(false)

/** Whether the task views below `TaskIconTheme` show NeKode Midnight. */
export const useMidnightTasks = (): boolean => useContext(MidnightTasks)

/** Tells the task icons below it whether the app shows NeKode Midnight. */
export function TaskIconTheme({ children }: { children: React.ReactNode }): React.JSX.Element {
  const midnight = useSettingsStore((state) => state.theme === 'nekode-midnight')
  return <MidnightTasks.Provider value={midnight}>{children}</MidnightTasks.Provider>
}

const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

const alert = (
  <path {...line} strokeWidth={2} d="M12 8v5M12 16.5h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />
)

// Shapes of the task views that the settings windows do not use, from nekode/index.html
// at Designs 3bd8696312e20c4e5e2cc42518395cc6daad9915.
const taskGlyphs = new Map<LucideIcon, React.ReactNode>([
  [Icon.sortAsc, <path key="shape" {...line} d="M12 19V5M6 11l6-6 6 6" />],
  [Icon.sortDesc, <path key="shape" {...line} d="M12 5v14M6 13l6 6 6-6" />],
  [
    Icon.search,
    <g key="shape" {...line}>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </g>,
  ],
  [
    Icon.sparkles,
    <path
      key="shape"
      {...line}
      strokeWidth={2}
      d="M11 4l1.900 5.100L18 11l-5.100 1.900L11 18l-1.900-5.100L4 11l5.100-1.900zM19 3v4M17 5h4M19 17v4M17 19h4"
    />,
  ],
  [
    Icon.stop,
    <rect key="shape" {...line} strokeWidth={2} x="4" y="4" width="16" height="16" rx="2.5" />,
  ],
  [Icon.continue, <path key="shape" {...line} strokeWidth={2} d="M13 19l9-7-9-7zM2 19l9-7-9-7z" />],
  [
    Icon.file,
    <path
      key="shape"
      {...line}
      d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"
    />,
  ],
  [Icon.check, <path key="shape" {...line} strokeWidth={2.2} d="M5 12.5l4.5 4.5L19 7" />],
  [
    Icon.bell,
    <path
      key="shape"
      {...line}
      d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.300 21a1.940 1.940 0 0 0 3.400 0"
    />,
  ],
  [Icon.fail, alert],
  [Icon.warning, alert],
])

/** Icon of the task views: the prototype shape in NeKode Midnight, Lucide in other themes. */
export function TaskIcon({
  icon: Glyph,
  size,
  className,
  strokeWidth,
}: {
  icon: LucideIcon
  size: number
  className?: string
  /** Of the Lucide icon only. */
  strokeWidth?: number
}): React.JSX.Element {
  const midnight = useMidnightTasks()
  const shape = midnight ? (taskGlyphs.get(Glyph) ?? glyphs.get(Glyph)) : undefined
  return shape === undefined ? (
    <Glyph aria-hidden size={size} className={className} strokeWidth={strokeWidth} />
  ) : (
    <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} className={className}>
      {shape}
    </svg>
  )
}
