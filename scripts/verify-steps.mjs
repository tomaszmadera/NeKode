// Admitted Windows request. Read this worktree's scripts only now.
import { runSteps } from './verify.mjs'

process.exitCode = runSteps(process.argv.slice(2))
