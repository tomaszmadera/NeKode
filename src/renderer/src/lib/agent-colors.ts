const SHORT_APP_NAMES: Readonly<Record<string, string>> = {
  antigravity: 'AGY',
  'claude code': 'Claude',
}

/** Short app name of a session: the agent as stored, or `Terminal` without one. */
export function getSessionAppName(agentName: string | undefined): string {
  const name = agentName?.trim() ?? ''
  if (name.length === 0) return 'Terminal'
  return SHORT_APP_NAMES[name.toLowerCase()] ?? name
}
