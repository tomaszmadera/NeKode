import { createRequire } from 'node:module'
import { constants, setPriority } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localWindows } from './local-windows.mjs'

const args = process.argv.slice(2)
// test:watch lets Vitest choose its default mode based on CI and the terminal.
const bareCli = args[0] === '--nekode-vitest-cli'
if (bareCli) args.shift()
// Package managers may forward their argument separator to the script.
if (args[0] === '--') args.shift()

// Windows passes BelowNormal to forked workers. Set it before loading Vitest.
if (localWindows) {
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
  } catch (error) {
    console.warn(`Cannot set Vitest priority to BelowNormal: ${error.message}`)
  }
}

const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
if (!bareCli) args.unshift('run')
process.argv = [process.execPath, cli, ...args]
await import(pathToFileURL(cli).href)
