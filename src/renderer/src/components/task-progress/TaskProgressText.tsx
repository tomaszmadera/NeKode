import type React from 'react'
import { Fragment } from 'react'

export const inlineCodeClass = 'nk-progress-code rounded bg-highlight px-1 py-0.5 font-mono text-xs'

/** Splits by position, so equal parts of one text keep stable keys. */
function parts(text: string, pattern: RegExp): { key: number; value: string; match: boolean }[] {
  let key = 0
  // The one capturing group of the pattern puts each match at an odd index.
  return text.split(pattern).map((value, index) => {
    const part = { key, value, match: index % 2 === 1 }
    key += value.length + 1
    return part
  })
}

/** Text with its fragments in backticks as inline code. */
export function InlineCodeText({ children }: { children: string }): React.JSX.Element {
  return (
    <>
      {parts(children, /`([^`]+)`/).map(({ key, value, match }) =>
        match ? (
          <code key={key} className={inlineCodeClass}>
            {value}
          </code>
        ) : (
          <Fragment key={key}>{value}</Fragment>
        ),
      )}
    </>
  )
}

/** Name of a step or a record; a range in it, such as D1-D6, stays on one line. */
export function RangeText({ children }: { children: string }): React.JSX.Element {
  return (
    <>
      {parts(children, /([A-Z]*\d+-[A-Z]*\d+)/).map(({ key, value, match }) =>
        match ? (
          <span key={key} className="whitespace-nowrap">
            {value}
          </span>
        ) : (
          <Fragment key={key}>{value}</Fragment>
        ),
      )}
    </>
  )
}
