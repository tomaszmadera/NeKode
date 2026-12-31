import type React from 'react'
import antigravity from '../../assets/program-marks/antigravity.svg'
import antigravityVector from '../../assets/program-marks/antigravity.svg?raw'
import claude from '../../assets/program-marks/claude.svg'
import claudeVector from '../../assets/program-marks/claude.svg?raw'
import codex from '../../assets/program-marks/codex.svg'
import codexVector from '../../assets/program-marks/codex.svg?raw'
import grok from '../../assets/program-marks/grok.svg'
import grokVector from '../../assets/program-marks/grok.svg?raw'
import hermes from '../../assets/program-marks/hermes.png'
import { Icon } from '../../lib/icons'
import { programMark } from '../../lib/program-mark'

// The marks belong to their owners. Claude, Codex, Grok and Antigravity come
// from the agent registry of the Zed editor. Hermes is a mask made from
// `nous-girl-black.svg` of the Hermes Agent repository (MIT). All of them were
// taken from the designs prototype `nekode` at fec7bdbe (NEKODE-271).
const SOURCES = { claude, codex, grok, antigravity, hermes }
const VECTORS = {
  claude: readVector(claudeVector),
  codex: readVector(codexVector),
  grok: readVector(grokVector),
  antigravity: readVector(antigravityVector),
}

function readVector(source: string): { viewBox: string; path: string } {
  const document = new DOMParser().parseFromString(source, 'image/svg+xml')
  const viewBox = document.documentElement.getAttribute('viewBox')
  const path = document.querySelector('path')?.getAttribute('d')
  if (!viewBox || !path) throw new Error('Invalid bundled program mark')
  return { viewBox, path }
}

/** Decorative mark of the program a profile starts, in the text color. */
export function ProgramMark({
  executable,
  midnight = false,
}: {
  executable: string
  midnight?: boolean
}): React.JSX.Element {
  const mark = programMark(executable)
  if (midnight && mark !== 'robot' && mark !== 'hermes') {
    const { viewBox, path } = VECTORS[mark]
    return (
      <svg
        aria-hidden="true"
        data-program={mark}
        className="shrink-0"
        width="18"
        height="14"
        viewBox={viewBox}
      >
        <path fill="currentColor" d={path} />
      </svg>
    )
  }
  return (
    <span
      aria-hidden="true"
      data-program={mark}
      className="flex h-[18px] w-[18px] shrink-0 items-center justify-center"
    >
      {mark === 'robot' ? (
        <Icon.agent size={14} />
      ) : (
        <span
          // The Hermes mark is a detailed drawing, so it fills the column.
          className={`bg-current ${mark === 'hermes' ? 'h-[18px] w-[18px]' : 'h-3.5 w-3.5'}`}
          style={{ mask: `url("${SOURCES[mark]}") center / contain no-repeat` }}
        />
      )}
    </span>
  )
}
