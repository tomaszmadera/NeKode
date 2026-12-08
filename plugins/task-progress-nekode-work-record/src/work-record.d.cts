export class AdapterFailure extends Error {
  readonly code: string
  constructor(code: string, message: string)
}
export function parseRecord(text: string): Record<string, unknown>
export function handle(action: string, params: unknown): Record<string, unknown>
