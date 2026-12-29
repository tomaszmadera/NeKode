import type React from 'react'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { IllustratedSurface } from './IllustratedSurface'

// The primary action reuses the host's project/chat creation flows.

export function WelcomeSurface({
  onAddProject,
  projectName,
  onNewChat,
  unopenedProjectName,
  onOpenUnopened,
}: {
  onAddProject: () => void
  projectName?: string
  onNewChat: () => void
  /** Project that was added but did not open; offered while no project is selected. */
  unopenedProjectName?: string
  onOpenUnopened?: () => void
}): React.JSX.Element {
  const hasProject = projectName !== undefined
  if (!hasProject && unopenedProjectName !== undefined && onOpenUnopened !== undefined) {
    return (
      <IllustratedSurface
        testId={TEST_ID.welcomeSurface}
        actionTestId={TEST_ID.welcomeOpenProjectButton}
        actionLabel="Open project"
        actionIcon={Icon.directory}
        onPrimaryAction={onOpenUnopened}
        projectLead="Added, but not open yet:"
        projectName={unopenedProjectName}
      />
    )
  }
  return (
    <IllustratedSurface
      testId={TEST_ID.welcomeSurface}
      actionTestId={hasProject ? TEST_ID.startNewChatButton : TEST_ID.welcomeAddProjectButton}
      actionLabel={hasProject ? 'New session' : 'Add project'}
      onPrimaryAction={hasProject ? onNewChat : onAddProject}
      projectName={projectName}
    />
  )
}
