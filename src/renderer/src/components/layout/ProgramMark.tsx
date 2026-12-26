import type React from 'react'
import antigravity from '../../assets/program-marks/antigravity.svg'
import claude from '../../assets/program-marks/claude.svg'
import codex from '../../assets/program-marks/codex.svg'
import grok from '../../assets/program-marks/grok.svg'
import hermes from '../../assets/program-marks/hermes.png'
import { Icon } from '../../lib/icons'
import { programMark } from '../../lib/program-mark'

// The marks belong to their owners. Claude, Codex, Grok and Antigravity come
// from the agent registry of the Zed editor. Hermes is a mask made from
// `nous-girl-black.svg` of the Hermes Agent repository (MIT). All of them were
// taken from the designs prototype `nekode` at fec7bdbe (NEKODE-271).
const SOURCES = { claude, codex, grok, antigravity, hermes }

/** Decorative mark of the program a profile starts, in the text color. */
export function ProgramMark({ executable }: { executable: string }): React.JSX.Element {
  const mark = programMark(executable)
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
