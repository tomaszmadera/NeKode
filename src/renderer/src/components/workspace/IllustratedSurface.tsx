import type React from 'react'
import midnightCat from '../../assets/brand/midnight-welcome-cat.svg'
import { Icon } from '../../lib/icons'
import { WelcomeIllustration } from './WelcomeIllustration'

// Shared artwork and content from design reference tmp/welcome-view/Main.dc.html.
// Bottom-anchored glowing cat vector silhouette, centered heading and primary action button.

export function IllustratedSurface({
  onPrimaryAction,
  actionLabel,
  actionTestId,
  testId,
  projectName,
  projectLead = 'Start an agent chat in',
  actionIcon: ActionIcon = Icon.plus,
}: {
  onPrimaryAction: () => void
  actionLabel: string
  actionTestId: string
  testId: string
  projectName?: string
  /** Text before the project name. */
  projectLead?: string
  actionIcon?: typeof Icon.plus
}): React.JSX.Element {
  return (
    <section className="artwork-root" data-testid={testId}>
      <WelcomeIllustration />
      <img className="artwork-bg-cat hidden" src={midnightCat} alt="" width={1200} height={600} />
      <div className="artwork-content">
        <div className="artwork-welcome">
          <h1>
            Welcome to <span translate="no">NeKode</span>
          </h1>
          {projectName ? (
            <p className="artwork-welcome-subtitle">
              {projectLead} <span className="artwork-project-badge">{projectName}</span>
            </p>
          ) : null}
          <button
            type="button"
            className="artwork-primary-btn"
            data-testid={actionTestId}
            aria-label={actionLabel}
            onClick={onPrimaryAction}
            // The button stays while its action changes: a held Enter that
            // opened a project must not start sessions.
            onKeyDown={(event) => {
              if (event.repeat && event.key === 'Enter') event.preventDefault()
            }}
          >
            <ActionIcon size={16} aria-hidden />
            <span>{actionLabel}</span>
            {actionLabel === 'New session' ? <kbd className="artwork-kbd">Ctrl N</kbd> : null}
          </button>
        </div>
      </div>
    </section>
  )
}
