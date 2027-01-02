import type React from 'react'

/** Start and Resume windows of a project with no selected profile (rule task-launch.no-profiles). */
export function NoAiProfiles({
  textTestId,
  buttonTestId,
  onChoose,
}: {
  textTestId: string
  buttonTestId: string
  onChoose: (() => void) | undefined
}): React.JSX.Element {
  return (
    <div className="nk-task-dialog-block mt-3 text-[12.6px]">
      <p className="nk-task-quiet text-ink-secondary" data-testid={textTestId}>
        This project has no AI profiles.
      </p>
      <button
        type="button"
        className="nk-task-button nk-task-button-outline mt-2 h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info"
        data-testid={buttonTestId}
        onClick={onChoose}
      >
        Choose AI profiles
      </button>
    </div>
  )
}
