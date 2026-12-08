// Bundled `NeKode work record` task-progress plugin (docs/features/task-progress-adapters/spec.md,
// "Adaptery dostarczane z aplikacją"). The mapping lives in work-record.cjs.
import { serveTaskProgress } from '../../shared/task-progress'
import { handle } from './work-record.cjs'

serveTaskProgress((action, params) => handle(action, params))
