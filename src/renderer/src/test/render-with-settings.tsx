import { type RenderResult, render } from '@testing-library/react'
import type React from 'react'
import { vi } from 'vitest'
import {
  createSettingsStore,
  type SettingsPersistence,
  type SettingsStoreApi,
  SettingsStoreContext,
} from '../stores/useSettingsStore'
import { createAppApiStub } from './app-api-stub'

/** Renders with a settings store, by default a fresh one over `app`. */
export function renderWithSettings(
  ui: React.ReactElement,
  {
    app = createAppApiStub(),
    settingsStore = createSettingsStore({ app, reportError: vi.fn() }),
  }: { app?: SettingsPersistence['app']; settingsStore?: SettingsStoreApi } = {},
): RenderResult & { settingsStore: SettingsStoreApi } {
  const result = render(ui, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <SettingsStoreContext.Provider value={settingsStore}>
        {children}
      </SettingsStoreContext.Provider>
    ),
  })
  return { ...result, settingsStore }
}
