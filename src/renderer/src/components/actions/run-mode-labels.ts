import type { ActionInput } from '@shared/ipc-contract'

/** Display names of the action run modes (Project Settings and the trust dialog). */
export const RUN_MODE_LABELS: Record<ActionInput['runMode'], string> = {
  background: 'Background',
  'new-terminal': 'New terminal',
  'bottom-terminal': 'Bottom terminal',
  'current-terminal': 'Current terminal',
  modal: 'Modal',
}
