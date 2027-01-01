import type { UsageAdapter } from './usage-contract'

export const SUBSCRIPTION_FIELD = 'subscription'
export const GO_SUBSCRIPTION = 'OpenCode Go'
export const GO_KEY_FIELD = 'goKey'

export function isBundledUsageQuota(adapter: UsageAdapter): boolean {
  return adapter.bundled === true && adapter.id === 'usage-quota'
}
