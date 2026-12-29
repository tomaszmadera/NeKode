import {
  isPluginEditorRevision,
  isPluginEditorText,
  PLUGIN_ACTION_ICONS,
  PLUGIN_TONES,
  PLUGIN_VIEW_ID_PATTERN,
  type PluginAction,
  type PluginBadge,
  type PluginEditorValue,
  type PluginItem,
  type PluginSection,
  type PluginTone,
  type PluginView,
} from '@shared/contracts/plugins-contract'
import { isSafeExternalUrl } from '@shared/safe-url'

/** A rejected `view/update`; the message is the reason shown as `Invalid view: <reason>`. */
export class ViewError extends Error {}

function fail(reason: string): never {
  throw new ViewError(reason)
}

function record(value: unknown, label: string, keys: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`${label} must be an object`)
  const object = value as Record<string, unknown>
  for (const key of Object.keys(object))
    if (!keys.includes(key)) fail(`${label} has unknown field "${key}"`)
  return object
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.length > max)
    fail(`${label} must be text of at most ${max} characters`)
  return value
}

function optionalText(value: unknown, label: string, max: number): string | undefined {
  return value === undefined ? undefined : text(value, label, max)
}

function tone(value: unknown, label: string): PluginTone {
  if (!(PLUGIN_TONES as readonly unknown[]).includes(value))
    fail(`${label} must be one of ${PLUGIN_TONES.join(', ')}`)
  return value as PluginTone
}

function id(value: unknown, label: string): string {
  if (typeof value !== 'string' || !PLUGIN_VIEW_ID_PATTERN.test(value))
    fail(`${label} must match [A-Za-z0-9._:-]{1,128}`)
  return value
}

function uniqueIds(ids: string[], label: string): void {
  if (new Set(ids).size !== ids.length) fail(`${label} ids must be unique`)
}

function actions(value: unknown, label: string, max: number): PluginAction[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > max) fail(`${label} must be at most ${max} actions`)
  const parsed = value.map((raw, index) => {
    const at = `${label}[${index}]`
    const a = record(raw, at, ['id', 'label', 'icon'])
    const action: PluginAction = {
      id: id(a.id, `${at}.id`),
      label: text(a.label, `${at}.label`, 40),
    }
    if (a.icon !== undefined) {
      if (!(PLUGIN_ACTION_ICONS as readonly unknown[]).includes(a.icon))
        fail(`${at}.icon must be one of ${PLUGIN_ACTION_ICONS.join(', ')}`)
      action.icon = a.icon as PluginAction['icon']
    }
    return action
  })
  uniqueIds(
    parsed.map((a) => a.id),
    label,
  )
  return parsed
}

function badges(value: unknown, label: string): PluginBadge[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 10) fail(`${label} must be at most 10 badges`)
  return value.map((raw, index) => {
    const at = `${label}[${index}]`
    const b = record(raw, at, ['label', 'href'])
    const badge: PluginBadge = { label: text(b.label, `${at}.label`, 40) }
    if (b.href !== undefined) {
      // Spec rule 19: only http(s) links; any other scheme rejects the whole view.
      if (typeof b.href !== 'string' || b.href.length > 2048 || !isSafeExternalUrl(b.href))
        fail(`${at}.href must be an http: or https: URL`)
      badge.href = b.href
    }
    return badge
  })
}

function item(raw: unknown, label: string): PluginItem {
  const i = record(raw, label, ['id', 'title', 'subtitle', 'status', 'badges', 'actions', 'busy'])
  const parsed: PluginItem = {
    id: id(i.id, `${label}.id`),
    title: text(i.title, `${label}.title`, 120),
  }
  const subtitle = optionalText(i.subtitle, `${label}.subtitle`, 200)
  if (subtitle !== undefined) parsed.subtitle = subtitle
  if (i.status !== undefined) {
    const s = record(i.status, `${label}.status`, ['label', 'tone'])
    parsed.status = {
      label: text(s.label, `${label}.status.label`, 40),
      tone: tone(s.tone, `${label}.status.tone`),
    }
  }
  const parsedBadges = badges(i.badges, `${label}.badges`)
  if (parsedBadges) parsed.badges = parsedBadges
  const parsedActions = actions(i.actions, `${label}.actions`, 6)
  if (parsedActions) parsed.actions = parsedActions
  if (i.busy !== undefined) {
    if (typeof i.busy !== 'boolean') fail(`${label}.busy must be a boolean`)
    parsed.busy = i.busy
  }
  return parsed
}

/** Validates one `view/update` payload `view` (spec rules 17-19). Throws ViewError. */
export function validateView(raw: unknown, allowEditor = false): PluginView {
  const keys = ['summary', 'notice', 'sections', 'emptyText']
  if (allowEditor) keys.push('editor')
  const v = record(raw, 'view', keys)
  const view: PluginView = { sections: [] }
  if (v.editor !== undefined) {
    const editor = record(v.editor, 'editor', ['id', 'label', 'saveActionId', 'text', 'revision'])
    view.editor = {
      id: id(editor.id, 'editor.id'),
      label: text(editor.label, 'editor.label', 80),
      saveActionId: id(editor.saveActionId, 'editor.saveActionId'),
      ...editorValue(editor),
    }
  }
  if (v.summary !== undefined) {
    const s = record(v.summary, 'summary', ['text', 'tone', 'tooltip', 'short'])
    view.summary = { text: text(s.text, 'summary.text', 40), tone: tone(s.tone, 'summary.tone') }
    const tooltip = optionalText(s.tooltip, 'summary.tooltip', 200)
    if (tooltip !== undefined) view.summary.tooltip = tooltip
    const short = optionalText(s.short, 'summary.short', 40)
    if (short !== undefined) view.summary.short = short
  }
  if (v.notice !== undefined) {
    const n = record(v.notice, 'notice', ['text', 'tone'])
    view.notice = { text: text(n.text, 'notice.text', 200), tone: tone(n.tone, 'notice.tone') }
  }
  const emptyText = optionalText(v.emptyText, 'emptyText', 200)
  if (emptyText !== undefined) view.emptyText = emptyText
  if (!Array.isArray(v.sections) || v.sections.length > 50)
    fail('sections must be an array of at most 50 sections')
  let items = 0
  view.sections = v.sections.map((raw, index): PluginSection => {
    const label = `sections[${index}]`
    const s = record(raw, label, ['id', 'title', 'actions', 'items'])
    if (!Array.isArray(s.items)) fail(`${label}.items must be an array`)
    items += s.items.length
    if (items > 500) fail('a view has at most 500 items')
    const section: PluginSection = {
      id: id(s.id, `${label}.id`),
      title: text(s.title, `${label}.title`, 80),
      items: s.items.map((entry, itemIndex) => item(entry, `${label}.items[${itemIndex}]`)),
    }
    uniqueIds(
      section.items.map((entry) => entry.id),
      `${label}.items`,
    )
    const sectionActions = actions(s.actions, `${label}.actions`, 6)
    if (sectionActions) section.actions = sectionActions
    return section
  })
  uniqueIds(
    view.sections.map((section) => section.id),
    'sections',
  )
  if (view.editor && viewHasAction(view, view.editor.saveActionId, view.editor.id))
    fail('editor action must be distinct from section and item actions')
  return view
}

export function validateEditorValue(raw: unknown): PluginEditorValue {
  return editorValue(record(raw, 'editor result', ['text', 'revision']))
}

function editorValue({ text, revision }: Record<string, unknown>): PluginEditorValue {
  if (!isPluginEditorText(text)) fail('editor.text must be text of at most 16 KiB in UTF-8')
  if (!isPluginEditorRevision(revision)) fail('editor.revision must be a non-negative safe integer')
  return { text, revision }
}

/** True when `actionId` is an action of the section or item `targetId` in `view` (spec rule 20). */
export function viewHasAction(
  view: PluginView | null,
  actionId: string,
  targetId: string,
): boolean {
  if (!view) return false
  for (const section of view.sections) {
    if (section.id === targetId && section.actions?.some((a) => a.id === actionId)) return true
    for (const entry of section.items)
      if (entry.id === targetId && entry.actions?.some((a) => a.id === actionId)) return true
  }
  return false
}

/** True when `href` is a badge link of `view`. */
export function viewHasLink(view: PluginView | null, href: string): boolean {
  return (
    view?.sections.some((section) =>
      section.items.some((entry) => entry.badges?.some((badge) => badge.href === href)),
    ) ?? false
  )
}
