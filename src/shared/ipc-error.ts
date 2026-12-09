// Typed error transport across the IPC bridge (spec Errors: validation
// failures reject with a typed error, no silent fallback).
//
// Electron serializes rejected invoke errors to a plain message string, and
// contextBridge clones plain objects but not custom Error subclasses. Main
// therefore serializes typed errors into the message
// (`APP_ERROR_MARKER + JSON payload`), and the preload bridge converts the
// rejection back into a plain, structured AppErrorPayload object.

export type AppErrorCode =
  | 'validation_error'
  | 'rate_limited'
  | 'unsupported'
  | 'io'
  | 'validation'
  | 'not_found'
  | 'conflict'
  | 'sqlite'
  | 'timeout'
  | 'protocol'
  | 'adapter'
  // Adapter-reported failure codes (spec kanban-adapter-interface Errors):
  // surfaced verbatim through toAppError so the renderer sees the adapter's
  // own typed code, not a collapsed generic 'adapter'.
  | 'auth'
  | 'network'
  | 'notFound'
  | 'config'
  | 'internal'
  | 'git_error'
  | 'unknown'

export type AppErrorKind = AppErrorCode

export const APP_ERROR_CODES: readonly AppErrorCode[] = [
  'validation_error',
  'rate_limited',
  'unsupported',
  'io',
  'validation',
  'not_found',
  'conflict',
  'sqlite',
  'timeout',
  'protocol',
  'adapter',
  'auth',
  'network',
  'notFound',
  'config',
  'internal',
  'git_error',
  'unknown',
]

export interface AppErrorPayload {
  nekodeAppError: true
  code: AppErrorCode
  kind?: AppErrorKind
  message: string
  channel?: string
  /**
   * Optional machine-readable sub-reason within a code, for a case the
   * renderer must tell apart without matching message text (for example
   * `LOCAL_TASK_FILE_MISSING` under `not_found`). Absent on most errors.
   */
  detail?: string
  /**
   * Optional string fields that belong to `detail`, for a refusal the
   * renderer answers with its own UI (for example the trust dialog of
   * `ACTION_UNTRUSTED`). Absent on most errors.
   */
  data?: Readonly<Record<string, string>>
}

export type NekodeAppError = AppErrorPayload

export const APP_ERROR_MARKER = '__nekode_app_error__'

/** Thrown in the main process; transported as a serialized payload string. */
export class AppError extends Error {
  readonly nekodeAppError = true as const
  readonly code: AppErrorCode
  readonly kind: AppErrorKind
  readonly channel: string | undefined
  readonly detail: string | undefined
  readonly data: Readonly<Record<string, string>> | undefined

  constructor(
    code: AppErrorCode,
    message: string,
    channel?: string,
    kind?: AppErrorKind,
    detail?: string,
    data?: Readonly<Record<string, string>>,
  ) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.kind = kind ?? code
    this.channel = channel
    this.detail = detail
    this.data = data
  }

  toPayload(): AppErrorPayload {
    return {
      nekodeAppError: true,
      code: this.code,
      kind: this.kind,
      message: this.message,
      channel: this.channel,
      ...(this.detail === undefined ? {} : { detail: this.detail }),
      ...(this.data === undefined ? {} : { data: { ...this.data } }),
    }
  }
}

export function serializeAppError(error: AppError): string {
  return `${APP_ERROR_MARKER}${JSON.stringify(error.toPayload())}`
}

/** Keeps a string `detail`; drops anything else so the field stays absent. */
function detailOf(value: unknown): { detail?: string } {
  return typeof value === 'string' ? { detail: value } : {}
}

/** Keeps `data` only as an object of string values; drops anything else. */
function dataOf(value: unknown): { data?: Readonly<Record<string, string>> } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const entries = Object.entries(value)
  if (!entries.every(([, entry]) => typeof entry === 'string')) return {}
  return { data: Object.fromEntries(entries) as Record<string, string> }
}

/** Normalizes legacy/alternative error codes to canonical names. */
export function normalizeAppErrorCode(code: AppErrorCode): AppErrorCode {
  if (code === 'validation_error') return 'validation'
  if (code === 'notFound') return 'not_found'
  return code
}

/**
 * Recognizes an app error from either form it can take on the renderer side:
 * a plain AppErrorPayload object (produced by the preload bridge) or an
 * Error/string whose message embeds the serialized payload (raw transport).
 * Returns null for anything else.
 */
export function parseAppErrorPayload(source: unknown): AppErrorPayload | null {
  if (typeof source === 'object' && source !== null && 'nekodeAppError' in source) {
    const candidate = source as Partial<AppErrorPayload> & { kind?: unknown }
    const rawCode = isAppErrorCode(candidate.code)
      ? candidate.code
      : isAppErrorCode(candidate.kind)
        ? candidate.kind
        : null
    if (
      candidate.nekodeAppError === true &&
      rawCode !== null &&
      typeof candidate.message === 'string'
    ) {
      const rawKind = isAppErrorCode(candidate.kind) ? candidate.kind : rawCode
      const resolvedCode = normalizeAppErrorCode(rawCode)
      const resolvedKind = normalizeAppErrorCode(rawKind)
      return {
        nekodeAppError: true,
        code: resolvedCode,
        kind: resolvedKind,
        message: candidate.message,
        channel: candidate.channel,
        ...detailOf(candidate.detail),
        ...dataOf(candidate.data),
      }
    }
    return null
  }

  const message =
    source instanceof Error ? source.message : typeof source === 'string' ? source : null
  if (message === null) {
    return null
  }
  const markerIndex = message.indexOf(APP_ERROR_MARKER)
  if (markerIndex === -1) {
    return null
  }
  try {
    const parsed = JSON.parse(message.slice(markerIndex + APP_ERROR_MARKER.length)) as
      | (Partial<AppErrorPayload> & { kind?: unknown })
      | null
    if (parsed !== null && typeof parsed.message === 'string') {
      const rawCode = isAppErrorCode(parsed.code)
        ? parsed.code
        : isAppErrorCode(parsed.kind)
          ? parsed.kind
          : null
      if (rawCode !== null) {
        const rawKind = isAppErrorCode(parsed.kind) ? parsed.kind : rawCode
        const resolvedCode = normalizeAppErrorCode(rawCode)
        const resolvedKind = normalizeAppErrorCode(rawKind)
        return {
          nekodeAppError: true,
          code: resolvedCode,
          kind: resolvedKind,
          message: parsed.message,
          channel: parsed.channel,
          ...detailOf(parsed.detail),
          ...dataOf(parsed.data),
        }
      }
    }
  } catch {
    // Marker present but payload malformed: treat as a non-app error.
  }
  return null
}

export function isAppErrorPayload(source: unknown): source is AppErrorPayload {
  return parseAppErrorPayload(source) !== null
}

/**
 * Normalizes any error, rejection, or raw message into a typed NekodeAppError / AppErrorPayload.
 * Preserves existing codes and kinds, or defaults to 'unknown'.
 */
export function toNekodeAppError(
  source: unknown,
  fallbackMessage = 'Unexpected error.',
  channel?: string,
): NekodeAppError {
  const parsed = parseAppErrorPayload(source)
  if (parsed !== null) {
    return channel && !parsed.channel ? { ...parsed, channel } : parsed
  }
  if (source instanceof AppError) {
    const payload = source.toPayload()
    return channel && !payload.channel ? { ...payload, channel } : payload
  }
  const message =
    source instanceof Error && source.message
      ? source.message
      : typeof source === 'string' && source.length > 0
        ? source
        : fallbackMessage
  return {
    nekodeAppError: true,
    code: 'unknown',
    kind: 'unknown',
    message,
    channel,
  }
}

export function formatErrorMessage(source: unknown, fallback = 'Unexpected error.'): string {
  return toNekodeAppError(source, fallback).message
}

/**
 * Maps main-process errors to the serialized transport form. Unknown errors
 * are sanitized to a generic message (raw OS/library errors can leak paths or
 * internals); callers log the original error on the main side.
 */
export function toTransportError(error: unknown, channel: string): Error {
  if (error instanceof AppError) {
    const withChannel =
      error.channel === undefined
        ? new AppError(error.code, error.message, channel, error.kind, error.detail, error.data)
        : error
    return new Error(serializeAppError(withChannel))
  }
  return new Error(serializeAppError(new AppError('unknown', 'Unexpected error.', channel)))
}

export function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && (APP_ERROR_CODES as readonly string[]).includes(value)
}
