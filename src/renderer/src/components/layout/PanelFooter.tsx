import type React from 'react'
import { useId } from 'react'
import mascot from '../../assets/sleeping-cat.webp'
import { Icon } from '../../lib/icons'
import { buildIssueReportUrl, platformFromUserAgent } from '../../lib/issue-report'
import { TEST_ID } from '../../lib/test-ids'
import './PanelFooter.css'

const REPORT_ISSUE_URL = buildIssueReportUrl(
  __APP_VERSION__,
  platformFromUserAgent(navigator.userAgent),
)

// Shared by the projects navigation and Project Files panel.
interface PanelFooterProps {
  midnight?: boolean
  onOpenAppSettings: (options?: { update?: boolean }) => void
  mascotVisible: boolean
  mascotError: string | null
  onToggleMascot: () => void
}

export function PanelFooter({
  midnight = false,
  onOpenAppSettings,
  mascotVisible,
  mascotError,
  onToggleMascot,
}: PanelFooterProps): React.JSX.Element {
  const settingsIconId = useId()
  return (
    <div className="shrink-0">
      {mascotVisible ? (
        <div className="panel-mascot" data-testid={TEST_ID.panelMascot}>
          <img src={mascot} alt="" width={400} height={210} draggable={false} />
        </div>
      ) : null}
      {mascotError !== null ? (
        <p role="alert" className="px-3 py-1 text-xs text-error">
          {mascotError}
        </p>
      ) : null}
      <div className="nk-panel-footer">
        <button
          type="button"
          className="nk-app-settings nk-footer-action"
          data-testid={TEST_ID.appSettingsButton}
          aria-label="App settings"
          aria-haspopup="dialog"
          title="App Settings"
          onClick={() => {
            onOpenAppSettings()
          }}
        >
          {midnight ? (
            <svg width="17" height="17" aria-hidden="true">
              <symbol id={settingsIconId} viewBox="0 0 24 24">
                <path
                  d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </symbol>
              <use href={`#${settingsIconId}`} />
            </svg>
          ) : (
            <Icon.settings size={18} strokeWidth={1.8} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className="nk-footer-action nk-mascot-toggle"
          data-testid={TEST_ID.mascotToggle}
          aria-label={mascotVisible ? 'Hide mascot' : 'Show mascot'}
          aria-pressed={mascotVisible}
          title={mascotVisible ? 'Hide mascot' : 'Show mascot'}
          onClick={onToggleMascot}
        >
          {midnight ? (
            <MidnightFooterIcon>
              <path d="M5 4l4 3.5h6L19 4v9a7 7 0 0 1-14 0z" />
              <path d="M9.5 12.5h.01M14.5 12.5h.01" strokeWidth="2.2" />
            </MidnightFooterIcon>
          ) : (
            <Icon.mascot size={18} strokeWidth={1.8} aria-hidden />
          )}
        </button>
        {/* target=_blank reaches setWindowOpenHandler, which opens allowlisted
            URLs in the system browser (src/main/index.ts). */}
        <button
          type="button"
          className="nk-footer-action"
          data-testid={TEST_ID.reportIssueLink}
          onClick={() => window.open(REPORT_ISSUE_URL, '_blank', 'noopener,noreferrer')}
          aria-label="Report a bug"
          title="Report a bug"
        >
          {midnight ? (
            <MidnightFooterIcon>
              <path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 0 1 6 0v1.1M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4" />
            </MidnightFooterIcon>
          ) : (
            <Icon.bug size={18} strokeWidth={1.8} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className="nk-panel-version ml-auto cursor-pointer border-0 bg-transparent p-0 font-mono text-[13px] text-ink-muted select-none hover:text-ink focus-visible:outline focus-visible:outline-info"
          data-testid={TEST_ID.panelAppVersion}
          title={`NeKode v${__APP_VERSION__}`}
          aria-label="Open app settings on the Update tab"
          onClick={() => onOpenAppSettings({ update: true })}
        >
          v{__APP_VERSION__}
        </button>
      </div>
    </div>
  )
}

function MidnightFooterIcon({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}
