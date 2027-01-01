import { availableParallelism, freemem } from 'node:os'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vitest/config'
import { localWindows } from './scripts/local-windows.mjs'

// Sample once per config load so both projects and watch reruns share
// the same estimate, even if available memory changes during startup.
let memoryCapacity: number | undefined

// Vitest applies VITEST_MAX_WORKERS after CLI options. Set the same final
// budget on both projects in the default sequence group before its pool starts.
const localWorkers: Plugin = {
  name: 'nekode-local-workers',
  configureVitest({ vitest, project }) {
    if (!localWindows) return
    const config = vitest.config
    const cpus = availableParallelism()
    const capacity = config.watch ? Math.floor(cpus / 2) : cpus - 1
    // Reserve 2 GiB for the desktop and estimate 1 GiB per active worker.
    memoryCapacity ??= Math.floor(freemem() / 1024 ** 3) - 2
    const ceiling = Math.max(1, Math.min(6, capacity, memoryCapacity))
    const cli = config.cliOptions.maxWorkers
    const requested = [config.maxWorkers, project.config.maxWorkers]
    if (cli !== undefined) {
      requested.push(
        String(cli).endsWith('%')
          ? Math.max(1, Math.round((Number.parseInt(String(cli), 10) / 100) * cpus))
          : Number(cli),
      )
    }
    let limit = config.cliOptions.fileParallelism === false ? 1 : ceiling
    for (const value of requested) {
      if (value === undefined) continue
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid Vitest maxWorkers')
      limit = Math.min(limit, value)
    }
    if (requested.some((value) => value > limit) && project === vitest.projects[0]) {
      console.warn(`Limiting Vitest maxWorkers to ${limit} on local Windows`)
    }
    config.maxWorkers = limit
    project.config.maxWorkers = limit
  },
}

// Vitest 5: environmentMatchGlobs was removed in Vitest 4; per-environment
// routing uses test.projects instead (node for main/preload/shared, jsdom for
// renderer components).
export default defineConfig({
  // Mirrors the renderer define in electron.vite.config.ts.
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
  },
  // Mirrors the resolve.alias entries in electron.vite.config.ts.
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@main': resolve('src/main'),
      '@renderer': resolve('src/renderer/src'),
    },
  },
  test: {
    // Renderer tests assert PTY writes synchronously, so the split-write
    // submit gap (lib/pty-submit.ts) must be 0 under jsdom; production never
    // sets this override (env.d.ts Window declaration).
    setupFiles: ['./src/renderer/src/test/vitest-setup.ts'],
    projects: [
      {
        plugins: [localWorkers],
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'src/main/**/*.test.ts',
            'src/preload/**/*.test.ts',
            'src/shared/**/*.test.ts',
            'plugins/**/*.test.ts',
          ],
        },
      },
      {
        plugins: [localWorkers],
        test: {
          name: 'renderer',
          environment: 'jsdom',
          include: ['src/renderer/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
})
