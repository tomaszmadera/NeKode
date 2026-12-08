export class AdapterFailure extends Error {
  readonly code: string
  constructor(code: string, message: string)
}
export class Cancelled extends Error {}
export function mapSnapshot(source: unknown, root: string): { tasks: Record<string, unknown>[] }
export function handle(
  action: string,
  params: unknown,
  signal?: AbortSignal,
): Promise<Record<string, unknown>>
