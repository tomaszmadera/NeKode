// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Icon } from '../../lib/icons'
import { TaskIcon, TaskIconTheme } from './TaskIcon'

const settings = vi.hoisted(() => ({ theme: 'nekode-midnight' }))

vi.mock('../../stores/useSettingsStore', () => ({
  useSettingsStore: (select: (state: typeof settings) => unknown) => select(settings),
}))

afterEach(cleanup)

describe('TaskIcon', () => {
  it.each([
    ['nekode-midnight', false],
    ['nekode-flat', true],
    ['nekode-float', true],
  ])('in %s draws the shared icon: %s', (theme, shared) => {
    settings.theme = theme
    const { container } = render(
      <TaskIconTheme>
        <TaskIcon icon={Icon.close} size={14} className="shrink-0" />
      </TaskIconTheme>,
    )
    const icon = container.querySelector('svg')
    expect(icon?.classList.contains('lucide')).toBe(shared)
    expect(icon?.classList.contains('shrink-0')).toBe(true)
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(icon?.getAttribute('width')).toBe('14')
  })

  it.each([
    ['stop', Icon.stop],
    ['check', Icon.check],
    ['bell', Icon.bell],
    ['run', Icon.run],
    ['continue', Icon.continue],
    ['file', Icon.file],
    ['retry', Icon.retry],
  ])('draws %s of the panels in the prototype shape', (_, icon) => {
    settings.theme = 'nekode-midnight'
    const { container } = render(
      <TaskIconTheme>
        <TaskIcon icon={icon} size={14} />
      </TaskIconTheme>,
    )
    expect(container.querySelector('svg')?.classList.contains('lucide')).toBe(false)
  })
})
