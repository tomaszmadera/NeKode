import type React from 'react'
import { useState } from 'react'
import { ACTION_BAR_PLACEHOLDERS, DEFAULT_ACTION_BAR_LAYOUT } from '../../lib/action-bar-layout'
import { TEST_ID } from '../../lib/test-ids'
import {
  GroupBox,
  GroupFooter,
  monoClass,
  NOT_SAVED_MESSAGE,
  primaryClass,
  quietClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
} from './settings-ui'

interface ActionBarLayoutSettingsProps {
  /** Effective template from the settings store. */
  value: string
  /** Warning for an invalid stored template, shown until a valid one is saved. */
  storedError: string | null
  /** Returns a validation message and writes nothing, or null after saving. */
  onSave: (next: string) => string | null
  onReset: () => void
}

/** Legend rows after the placeholders: the grouping syntax (spec Behaviour 3, 7). */
const SYNTAX = [
  { term: 'space', description: 'Separates groups of buttons' },
  { term: '|', description: 'Joins buttons into one group' },
]

/** Settings > General > Action bar (spec action-bar-layout Behaviour 7, 8). */
export function ActionBarLayoutSettings({
  value,
  storedError,
  onSave,
  onReset,
}: ActionBarLayoutSettingsProps): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  const [validation, setValidation] = useState<string | null>(null)
  const [status, setStatus] = useState<'saved' | 'reset' | 'failed' | null>(null)
  const [seenValue, setSeenValue] = useState(value)
  const fieldId = 'app-action-bar-layout'
  const errorId = `${fieldId}-error`

  // Hydration or a failed save changes the effective value from outside. A save
  // or reset stores the trimmed draft, so any other value means it was not kept.
  if (value !== seenValue) {
    setSeenValue(value)
    if (value !== draft.trim()) setStatus(status === null ? null : 'failed')
    setDraft(value)
  }

  function save(): void {
    const result = onSave(draft)
    setValidation(result)
    setStatus(result === null ? 'saved' : null)
  }

  const shownError = validation ?? storedError

  return (
    <SettingsGroup label="Action bar">
      <SectionLabel title="Action bar" />
      <GroupBox>
        <div className="flex flex-col gap-2 px-4 py-3">
          <label htmlFor={fieldId} className="text-[13px] font-medium text-ink">
            Action bar layout
          </label>
          <p className="text-xs text-ink-muted">
            Order and groups of the buttons in the action row above the session. Leave a button out
            to hide it.
          </p>
          <input
            id={fieldId}
            type="text"
            className={monoClass}
            value={draft}
            spellCheck={false}
            aria-invalid={shownError !== null}
            aria-describedby={shownError !== null ? errorId : undefined}
            data-testid={TEST_ID.settingsActionBarLayout}
            onChange={(event) => {
              setDraft(event.target.value)
              setValidation(null)
              setStatus(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              save()
            }}
          />
          {shownError !== null ? (
            <p
              id={errorId}
              role="alert"
              data-testid={TEST_ID.settingsActionBarLayoutError}
              className="text-xs text-danger"
            >
              {shownError}
            </p>
          ) : null}
          <dl
            data-testid={TEST_ID.settingsActionBarLayoutLegend}
            className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs"
          >
            {ACTION_BAR_PLACEHOLDERS.map((placeholder) => (
              <div key={placeholder.name} className="contents">
                <dt className="font-mono text-ink">{`{${placeholder.name}}`}</dt>
                <dd className="m-0 text-ink-muted">{placeholder.description}</dd>
              </div>
            ))}
            {SYNTAX.map((row) => (
              <div key={row.term} className="contents">
                <dt className="font-mono text-ink">{row.term}</dt>
                <dd className="m-0 text-ink-muted">{row.description}</dd>
              </div>
            ))}
          </dl>
        </div>
        <GroupFooter
          status={
            <SaveStatus
              saved={status !== null}
              error={status === 'failed' ? NOT_SAVED_MESSAGE : null}
              message={status === 'reset' ? 'Default restored' : 'Saved'}
            />
          }
        >
          <button
            type="button"
            className={quietClass}
            data-testid={TEST_ID.settingsActionBarLayoutReset}
            onClick={() => {
              onReset()
              setDraft(DEFAULT_ACTION_BAR_LAYOUT)
              setValidation(null)
              setStatus('reset')
            }}
          >
            Restore default
          </button>
          <button
            type="button"
            className={primaryClass}
            data-testid={TEST_ID.settingsActionBarLayoutSave}
            onClick={save}
          >
            Save
          </button>
        </GroupFooter>
      </GroupBox>
    </SettingsGroup>
  )
}
