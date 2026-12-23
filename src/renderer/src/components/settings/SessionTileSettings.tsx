import type React from 'react'
import { useState } from 'react'
import { DEFAULT_SSH_TILE_TEMPLATE, SSH_TILE_PLACEHOLDERS } from '../../lib/ssh-tile-template'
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

interface SessionTileSettingsProps {
  /** Effective template from the settings store. */
  value: string
  /** Warning for an invalid stored template, shown until a valid one is saved. */
  storedError: string | null
  /** Returns a validation message and writes nothing, or null after saving. */
  onSave: (next: string) => string | null
  onReset: () => void
}

/** Settings > General > Session tiles (spec ssh-session-tile-format Behaviour 5, 6). */
export function SessionTileSettings({
  value,
  storedError,
  onSave,
  onReset,
}: SessionTileSettingsProps): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  const [validation, setValidation] = useState<string | null>(null)
  const [status, setStatus] = useState<'saved' | 'reset' | 'failed' | null>(null)
  const [seenValue, setSeenValue] = useState(value)
  const fieldId = 'app-ssh-tile-template'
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
    <SettingsGroup label="Session tiles">
      <SectionLabel title="Session tiles" />
      <GroupBox>
        <div className="flex flex-col gap-2 px-4 py-3">
          <label htmlFor={fieldId} className="text-[13px] font-medium text-ink">
            SSH tile second line
          </label>
          <p className="text-xs text-ink-muted">
            Second line of session tiles for SSH projects in the Sessions view.
          </p>
          <input
            id={fieldId}
            type="text"
            className={monoClass}
            value={draft}
            spellCheck={false}
            aria-invalid={shownError !== null}
            aria-describedby={shownError !== null ? errorId : undefined}
            data-testid={TEST_ID.settingsSshTileTemplate}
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
              data-testid={TEST_ID.settingsSshTileTemplateError}
              className="text-xs text-danger"
            >
              {shownError}
            </p>
          ) : null}
          <dl
            data-testid={TEST_ID.settingsSshTileTemplateLegend}
            className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs"
          >
            {SSH_TILE_PLACEHOLDERS.map((placeholder) => (
              <div key={placeholder.name} className="contents">
                <dt className="font-mono text-ink">{`{${placeholder.name}}`}</dt>
                <dd className="m-0 text-ink-muted">{placeholder.description}</dd>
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
            data-testid={TEST_ID.settingsSshTileTemplateReset}
            onClick={() => {
              onReset()
              setDraft(DEFAULT_SSH_TILE_TEMPLATE)
              setValidation(null)
              setStatus('reset')
            }}
          >
            Restore default
          </button>
          <button
            type="button"
            className={primaryClass}
            data-testid={TEST_ID.settingsSshTileTemplateSave}
            onClick={save}
          >
            Save
          </button>
        </GroupFooter>
      </GroupBox>
    </SettingsGroup>
  )
}
