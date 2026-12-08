// Bundled `Agent Harness` task-progress plugin (docs/features/task-progress-adapters/spec.md,
// "Adaptery dostarczane z aplikacją"). The mapping lives in agent-harness.cjs;
// `$/cancelRequest` kills only that request's task-status process tree.
import { serveTaskProgress } from '../../shared/task-progress'
import { handle } from './agent-harness.cjs'

serveTaskProgress((action, params, signal) => handle(action, params, signal))
