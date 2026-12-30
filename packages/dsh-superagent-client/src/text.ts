/** Localization, reason formatting, message marker cleanup, and relative timestamp helpers. */
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { DshSuperagentKey } from './locales.ts'
import type { Localized } from '../../../src/sources/kind.ts'
import type { SetupProblem } from '../../../src/setup.ts'
import type { Health } from '../../../src/sources/host.ts'
import type { AcceptanceEvidence, GateStatus } from '../../../src/environment/model.ts'
import { reasonText, type Reason } from '../../../src/core/reasons.ts'

export type T = Translate<DshSuperagentKey>
export const errorText = (failure: unknown): string => failure instanceof Error ? failure.message : String(failure)
export const localized = (t: T, text: Localized | string | undefined): string =>
  typeof text === 'string' ? text : text ? text[t('lang') === 'en' ? 'en' : 'zh'] : ''
export const actorName = (t: T, actor: { name?: Localized } | undefined): string => actor?.name ? localized(t, actor.name)
  : t('automatedNotice')
export function valueLabel(t: T, group: string, key: string | undefined): string {
  if (!key) return ''
  const name = `${group}.${key}` as DshSuperagentKey
  const text = t(name)
  return text === name ? key : text
}
/** Format one or more structured or raw reasons in the active UI language, truncating multi-line host errors to their first line. */
export function reasonLabel(t: T, reason: string | Reason | readonly Reason[] | undefined): string {
  if (typeof reason === 'string') return reason ? label(t, { code: reason }) : ''
  return [reason ?? []].flat().map(item => label(t, item)).filter(Boolean).join('；')
}
function label(t: T, reason: Reason): string {
  const key = `reason.${reason.code}` as DshSuperagentKey
  const text = reason.code === 'said' ? reason.values?.text ?? '' : t(key, reason.values)
  if (reason.code !== 'said' && text !== key) return text
  const written = reason.code === 'said' ? text : reasonText({ ...reason, triggerId: undefined })
  if (/^\w*Error\b/.test(written)) { const first = written.split('\n')[0]!; return first.length > 140 ? `${first.slice(0, 140)}…` : first }
  return written
}
export const setupText = (t: T, problem: Pick<SetupProblem, 'code' | 'values'>): string => t(`setup.${problem.code}`, problem.values)
export const healthText = (t: T, health: Pick<Health, 'detail' | 'code' | 'values'>): string =>
  health.code ? t(`healthCode.${health.code}` as const, health.values) : health.detail
/** Built-in gate titles follow the panel language by gate id; custom gates keep their configured name. */
export function gateLabel(t: T, gate: { gateId?: string; id?: string; name?: string }): string {
  const id = gate.gateId ?? gate.id ?? ''
  const key = `gate.${id}` as DshSuperagentKey
  const text = id ? t(key) : ''
  return text && text !== key ? text : gate.name ?? id
}
const GATE_STATUS_KEYS: Record<GateStatus, DshSuperagentKey> = {
  passed: 'duty.gatePassed', failed: 'duty.gateFailed', skipped: 'duty.gateSkipped', timed_out: 'duty.gateTimedOut', error: 'duty.gateError',
}
export function gateStatusLabel(t: T, status: GateStatus | string): string {
  const key = (GATE_STATUS_KEYS as Record<string, DshSuperagentKey | undefined>)[status]
  return key ? t(key) : status
}
export function gateMeta(t: T, gate: Pick<AcceptanceEvidence['gates'][number], 'status' | 'durationMs' | 'exitCode'>): string {
  const status = gateStatusLabel(t, gate.status)
  return gate.exitCode === null || gate.exitCode === undefined
    ? t('duty.gateMetaNoCode', { status, duration: String(gate.durationMs) })
    : t('duty.gateMeta', { status, duration: String(gate.durationMs), code: String(gate.exitCode) })
}
const SKIP_REASON_KEYS: Record<string, DshSuperagentKey> = {
  'Not applicable to this change set': 'gate.skip.notApplicable',
  'no added or modified test files to verify': 'gate.skip.redNoTests',
  'only deleted test files changed; nothing to red-check': 'gate.skip.redDeletedOnly',
  'no changed test + production source pair to mutation-check': 'gate.skip.breakNoPair',
  'no supported semantic operator on an added production line': 'gate.skip.breakNoOperator',
  'web-ui-smoke is not selected for this change set': 'gate.skip.uiSmokeNotSelectedSimple',
}
const UI_SMOKE_SKIP = /^web-ui-smoke is not selected for (\d+) changed path\(s\) at ready phase$/
/** Localized explanation for the host's known skip markers; an operator-defined reason stays as written. */
export function skipReasonLabel(t: T, reason: string | undefined): string {
  if (!reason) return ''
  const trimmed = reason.trim()
  const key = SKIP_REASON_KEYS[trimmed]
  if (key) return t(key)
  const match = UI_SMOKE_SKIP.exec(trimmed)
  if (match) return t('gate.skip.uiSmokeNotSelected', { count: match[1]! })
  return trimmed
}
const ACCEPTANCE_REASON_KEYS: Partial<Record<string, DshSuperagentKey>> = {
  'gates-required': 'duty.acceptanceSummary.gatesRequired',
  'no-gates': 'duty.acceptanceSummary.noGates',
  'head-moved': 'duty.acceptanceSummary.headMoved',
  superseded: 'duty.acceptanceSummary.superseded',
}
const shortCommit = (value: string | undefined): string => !value ? '—' : value.length > 12 ? value.slice(0, 12) : value
/**
 * Localized host-acceptance summary built from structured record fields, so stored English host messages do not leak into
 * the Chinese panel. Raw gate output stays in the gate rows, and a legacy record without structured fields falls back to
 * its stored message.
 */
export function acceptanceSummary(t: T, item: Pick<AcceptanceEvidence, 'status' | 'reason' | 'commit' | 'gates' | 'dirty' | 'message'>): string {
  if (item.status === 'verified') {
    const passed = item.gates.filter(gate => gate.status === 'passed').length
    const skipped = item.gates.filter(gate => gate.status === 'skipped').length
    if (item.gates.length > 0) return t(skipped > 0 ? 'duty.acceptanceSummary.verifiedSkipped' : 'duty.acceptanceSummary.verified',
      { commit: shortCommit(item.commit), passed: String(passed), skipped: String(skipped) })
    return t('duty.acceptance.verified')
  }
  if (item.reason === 'gates-failed' || item.reason === 'gate-error') {
    const failed = item.gates.find(gate => gate.status !== 'passed' && gate.status !== 'skipped')
    if (failed) {
      const gate = gateLabel(t, failed)
      if (failed.status === 'timed_out') return t('duty.acceptanceSummary.gateTimedOut', { gate })
      if (failed.status === 'error') return t('duty.acceptanceSummary.gateError', { gate })
      return failed.exitCode === null || failed.exitCode === undefined
        ? t('duty.acceptanceSummary.gateFailedNoCode', { gate })
        : t('duty.acceptanceSummary.gateFailed', { gate, code: String(failed.exitCode) })
    }
    return t(item.reason === 'gate-error' ? 'duty.acceptanceReason.gate-error' : 'duty.acceptanceReason.gates-failed')
  }
  if (item.reason === 'dirty-worktree') return t('duty.acceptanceSummary.dirtyWorktree', { count: String(item.dirty?.length ?? 0) })
  if (item.reason === 'not-git') {
    const base = t('duty.acceptanceSummary.notGit')
    const detail = item.message?.match(/:\s*([\s\S]+)$/)?.[1]?.trim()
    return detail ? `${base} ${detail}` : base
  }
  const reasonKey = item.reason ? ACCEPTANCE_REASON_KEYS[item.reason] : undefined
  if (reasonKey) return t(reasonKey)
  if (item.reason) return reasonLabel(t, item.reason) || item.message || ''
  return item.message || t(`duty.acceptance.${item.status}` as DshSuperagentKey)
}
/** Replaces Feishu and GitHub content placeholders (images, cards, media, forwards, unresolved mentions) with localized labels. */
export function readableMarkers(t: T, text: string): string {
  return text.replace(/!\[[^\]]*\]\([^)]*\)|\[Image: [^\]]*\]|\[image\]/g, t('imageMarker'))
    .replace(/\[Chat card: [^\]]*\]/g, t('cardMarker'))
    .replace(/\[Media: [^\]]*\]/g, t('mediaMarker')).replace(/\[Merged forward\]/g, t('forwardMarker'))
    .replace(/@_user_\d+/g, t('unknownMention'))
}
const timeLocale = (lang: string) => lang === 'en' ? 'en' : 'zh-CN'
export function when(value: string | undefined, lang: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const seconds = Math.round((date.getTime() - Date.now()) / 1000)
  if (Math.abs(seconds) < 86_400) {
    const relative = new Intl.RelativeTimeFormat(timeLocale(lang), { numeric: 'auto' })
    if (Math.abs(seconds) < 60) return relative.format(0, 'second')
    if (Math.abs(seconds) < 3600) return relative.format(Math.round(seconds / 60), 'minute')
    return relative.format(Math.round(seconds / 3600), 'hour')
  }
  const sameYear = date.getFullYear() === new Date().getFullYear()
  const year = sameYear ? {} : { year: 'numeric' } as const
  return date.toLocaleString(timeLocale(lang), { ...year, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
export function fullTime(value: string | undefined, lang: string): string {
  const date = new Date(value ?? '')
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(timeLocale(lang))
}
