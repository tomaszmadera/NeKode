// Project avatar and color utilities.
// Initials extraction, deterministic color assignment, and the 7-shade palette.

export const PROJECT_COLOR_PALETTE = [
  '#8B7CF6', // lavender
  '#5AA9FF', // blue
  '#F59E8B', // salmon
  '#4ADE80', // green
  '#F2C94C', // yellow
  '#F472B6', // pink
  '#2DD4BF', // teal
] as const

export type ProjectColor = (typeof PROJECT_COLOR_PALETTE)[number]

/** Variable of each palette shade. Only Midnight sets them. */
const PROJECT_COLOR_VARIABLES: Record<ProjectColor, string> = {
  '#8B7CF6': '--midnight-project-violet',
  '#5AA9FF': '--midnight-project-blue',
  '#F59E8B': '--midnight-project-salmon',
  '#4ADE80': '--midnight-project-green',
  '#F2C94C': '--midnight-project-yellow',
  '#F472B6': '--midnight-project-pink',
  '#2DD4BF': '--midnight-project-teal',
}

/**
 * CSS value that paints a project color. Midnight replaces a palette shade
 * through its variable; the saved value stays the same. Other colors stay as they are.
 */
export function projectColorCss(color: string): string {
  const shade = PROJECT_COLOR_PALETTE.find((entry) => entry === color.toUpperCase())
  return shade === undefined ? color : `var(${PROJECT_COLOR_VARIABLES[shade]}, ${color})`
}

/**
 * Extracts initials for the project avatar.
 * Splits by whitespace and hyphens, takes first letter of up to two words, uppercase.
 * Examples:
 * NEKODE -> N
 * URUKI V2 -> UV
 * AGENT-HARNESS -> AH
 * GERDE.PL -> G
 * HERMES-VOICE-ASSISTANT -> HV
 * IMAGE-TO-UI -> IT
 * VRC-MEIDO -> VM
 */
export function getProjectInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s-]+/)
    .filter((word) => word.length > 0)
  if (words.length === 0) return ''
  const firstLetters = words.slice(0, 2).map((word) => {
    return Array.from(word)[0]?.toUpperCase() ?? ''
  })
  return firstLetters.join('')
}

/**
 * Stable 32-bit string hash (djb2).
 */
function hashString(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0
  }
  return hash
}

/**
 * Deterministically computes a color from the 7-color palette for a given identifier.
 */
function getDeterministicProjectColor(identifier: string): string {
  const hash = hashString(identifier)
  const index = hash % PROJECT_COLOR_PALETTE.length
  return PROJECT_COLOR_PALETTE[index] ?? PROJECT_COLOR_PALETTE[0]
}

/**
 * Resolves the project color:
 * 1. User manual color if provided and non-empty.
 * 2. Otherwise deterministic color from project id.
 */
export function getProjectColor(
  project: { id: string; path?: string },
  customColor?: string | null,
): string {
  if (customColor && customColor.trim().length > 0) {
    return customColor.trim()
  }
  return getDeterministicProjectColor(project.id)
}
