import type { UsageAdapter } from '@shared/contracts/usage-contract'
import {
  GO_SUBSCRIPTION,
  isBundledUsageQuota,
  SUBSCRIPTION_FIELD,
} from '@shared/contracts/usage-quota-provider'
import { useCallback, useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing, secondaryClass } from '../settings/settings-ui'

const directServices = [
  {
    id: 'chatgpt',
    subscription: 'ChatGPT',
    method: 'Via Codex',
    setup: 'Sign in with ChatGPT in Codex and make codex available on PATH.',
    warning: 'The Codex app-server protocol is experimental and may change.',
  },
  {
    id: 'claude',
    subscription: 'Claude',
    method: 'Via Claude Code',
    setup:
      'Sign in with Claude Code. Usage Quota uses its local credentials to read Anthropic usage.',
    warning: 'The Anthropic usage endpoint is unofficial and may change.',
  },
  {
    id: 'google-ai',
    subscription: 'Google AI',
    displayLabel: 'Antigravity (AGY) · Google AI',
    method: 'Via AGY',
    setup: 'Sign in with Antigravity and make agy available on PATH.',
    warning: 'The AGY usage output may change with CLI updates.',
  },
  {
    id: 'grok',
    subscription: 'Grok',
    method: 'Via Grok CLI',
    setup:
      'Sign in with Grok CLI. Usage Quota uses its local credentials to read weekly billing usage.',
    warning: 'The Grok billing endpoint is unofficial and may change.',
  },
  {
    id: 'opencode-go',
    subscription: GO_SUBSCRIPTION,
    method: 'Via OpenCode Go API',
    setup: 'Enter the Go API key for this source.',
    warning: 'The OpenCode Go usage endpoint is unofficial and may change.',
  },
]

export function bundledServices(adapter: UsageAdapter | undefined) {
  if (!adapter || !isBundledUsageQuota(adapter)) return []
  const declared = adapter.configSchema.find((field) => field.key === SUBSCRIPTION_FIELD)?.choices
  return directServices
    .filter((service) => declared?.includes(service.subscription))
    .map((service) => ({ ...service, label: service.displayLabel ?? service.subscription }))
}

export interface UsageSourceMethod {
  adapter: UsageAdapter
  subscription?: string
  label: string
}

interface Service {
  label: string
  defaultLabel: string
  methods: UsageSourceMethod[]
}

function availableServices(adapters: UsageAdapter[]): [string, Service][] {
  const services = new Map<string, Service>()
  for (const adapter of adapters) {
    const subscriptions = bundledServices(adapter)
    if (subscriptions.length) {
      for (const service of subscriptions) {
        const key = `service:${service.id}`
        const method = { adapter, subscription: service.subscription, label: service.label }
        const existing = services.get(key)
        services.set(key, {
          label: service.label,
          defaultLabel: service.subscription,
          methods: [method, ...(existing?.methods ?? [])],
        })
      }
      continue
    }
    const key = adapter.serviceId ? `service:${adapter.serviceId}` : `adapter:${adapter.id}`
    const existing = services.get(key)
    const method = { adapter, label: existing?.defaultLabel ?? adapter.name }
    if (existing) existing.methods.push(method)
    else services.set(key, { label: method.label, defaultLabel: method.label, methods: [method] })
  }
  return Array.from(services)
}

const optionClass = cn(
  'block w-full rounded-[8px] border border-edge bg-button px-3 py-2 text-left text-ink hover:bg-highlight',
  focusRing,
)

function MethodDetails({ method }: { method: UsageSourceMethod }): React.JSX.Element {
  const { adapter, subscription } = method
  const service = directServices.find((item) => item.subscription === subscription)
  return (
    <span className="mt-0.5 block text-xs text-ink-secondary">
      {adapter.bundled ? 'Shipped' : 'Added by you'}
      {!adapter.enabled ? ' · Disabled' : adapter.running ? '' : ' · Not running'}
      {adapter.experimental ? ' · Experimental' : ''}
      {service ? ` · ${service.method}` : adapter.summary ? ` · ${adapter.summary}` : ''}
    </span>
  )
}

export function UsageSourcePicker({
  adapters,
  onPick,
  onCancel,
}: {
  adapters: UsageAdapter[]
  onPick(method: UsageSourceMethod): void
  onCancel(): void
}): React.JSX.Element {
  const [serviceKey, setServiceKey] = useState<string | null>(null)
  const [lastService, setLastService] = useState<string | null>(null)
  const focusOption = useCallback((button: HTMLButtonElement | null) => button?.focus(), [])
  const services = availableServices(adapters)
  const current = services.find(([key]) => key === serviceKey)?.[1]
  const heading = current ? `Connect to ${current.label}` : 'Choose a service'

  return (
    <fieldset className="space-y-2" aria-label={heading}>
      <legend className="mb-1 font-medium">{heading}</legend>
      {current
        ? current.methods.map((method, index) => (
            <button
              ref={index === 0 ? focusOption : undefined}
              key={method.adapter.id}
              type="button"
              className={optionClass}
              onClick={() =>
                onPick({
                  ...method,
                  label: method.subscription ? method.label : current.defaultLabel,
                })
              }
            >
              <span className="font-medium">{method.adapter.name}</span>
              <MethodDetails method={method} />
            </button>
          ))
        : services.map(([key, service]) => (
            <button
              ref={key === (lastService ?? services[0]?.[0]) ? focusOption : undefined}
              key={key}
              type="button"
              className={optionClass}
              onClick={() => {
                if (service.methods.length === 1) onPick(service.methods[0])
                else {
                  setLastService(key)
                  setServiceKey(key)
                }
              }}
            >
              <span className="font-medium">{service.label}</span>
              {service.methods.length === 1 ? (
                <MethodDetails method={service.methods[0]} />
              ) : (
                <span className="mt-0.5 block text-xs text-ink-secondary">
                  {service.methods.length} connection methods
                </span>
              )}
            </button>
          ))}
      <button
        type="button"
        className={secondaryClass}
        onClick={() => (current ? setServiceKey(null) : onCancel())}
      >
        Back
      </button>
    </fieldset>
  )
}
