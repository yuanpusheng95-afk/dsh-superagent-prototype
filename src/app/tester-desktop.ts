/** Computer Use desktop-app acceptance for the independent tester, bound to the exact head and retained artifacts. */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { TesterChangeSet } from './tester-ui.ts'

export const DESKTOP_SMOKE_MARKERS = ['简报', '工作', '来源', '标准与复盘'] as const

export interface TesterDesktopEvidence {
  required: boolean
  ran: boolean
  ok: boolean
  head: string
  base?: string
  changedPaths?: string[]
  runner?: 'cua'
  app?: string
  windowId?: string
  markers?: string[]
  environmentPack?: string
  evidencePath?: string
  screenshot?: string
  summary?: string
  error?: string
}

export interface TesterDesktopPlan {
  required: boolean
  head: string
  base?: string
  changedPaths?: string[]
  repository?: string
  artifactDir?: string
  resultPath?: string
  screenshotPath?: string
  summary?: string
}

export interface TesterDesktopInput {
  ticketId: string
  stateDir: string
  repository: string
}

/** Decide whether the Computer Use layer applies and reserve the per-ticket/head artifact paths before the tester runs. */
export function planTesterDesktop(change: TesterChangeSet, input: TesterDesktopInput): TesterDesktopPlan {
  if (!change.ok) {
    return { required: false, head: change.head, ...(change.base ? { base: change.base } : {}), changedPaths: change.changedPaths,
      summary: 'desktop-smoke applicability could not be determined because the change set could not be read' }
  }
  if (!change.desktopRequired) {
    return { required: false, head: change.head, ...(change.base ? { base: change.base } : {}), changedPaths: change.changedPaths,
      summary: 'desktop-smoke is not selected by the verification plan for this change set' }
  }
  const artifactDir = join(input.stateDir, 'tester-desktop', input.ticketId.slice(0, 16), change.head.slice(0, 12))
  mkdirSync(artifactDir, { recursive: true })
  const resultPath = join(artifactDir, 'dsh-desktop-smoke-result.json')
  const screenshotPath = join(artifactDir, 'dsh-desktop-smoke.png')
  rmSync(resultPath, { force: true })
  rmSync(screenshotPath, { force: true })
  return { required: true, head: change.head, ...(change.base ? { base: change.base } : {}), changedPaths: change.changedPaths,
    repository: input.repository, artifactDir, resultPath, screenshotPath }
}

/**
 * Validate the desktop smoke the tester performed through Computer Use. A pass requires an actual
 * `cua_run_code` invocation, a non-empty screenshot, and result JSON bound to the exact head.
 */
export function finalizeTesterDesktop(plan: TesterDesktopPlan, cuaCalls: number): TesterDesktopEvidence {
  const shared = { head: plan.head, ...(plan.base ? { base: plan.base } : {}), changedPaths: plan.changedPaths?.slice(0, 200) }
  if (!plan.required) return { required: false, ran: false, ok: true, ...shared, summary: plan.summary ?? 'desktop-smoke is not selected for this change set' }
  const fail = (error: string): TesterDesktopEvidence => ({
    required: true, ran: cuaCalls > 0 || !!plan.resultPath && existsSync(plan.resultPath), ok: false, ...shared, runner: 'cua',
    ...(plan.resultPath ? { evidencePath: plan.resultPath } : {}),
    ...(plan.screenshotPath && existsSync(plan.screenshotPath) ? { screenshot: plan.screenshotPath } : {}),
    summary: 'Computer Use desktop acceptance did not produce valid evidence', error,
  })
  if (cuaCalls <= 0) return fail('Tester did not invoke the Computer Use tool (cua_run_code); desktop acceptance cannot pass without actually operating the app')
  if (!plan.resultPath || !plan.screenshotPath) return fail('Desktop acceptance artifact paths were not prepared')
  if (!existsSync(plan.resultPath)) return fail(`Tester did not write the desktop smoke result: ${plan.resultPath}`)
  let result: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(plan.resultPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('Desktop smoke result JSON must be an object')
    result = parsed as Record<string, unknown>
  } catch (error) {
    return fail(`Could not parse desktop smoke result ${plan.resultPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (result.ok !== true) return fail(typeof result.error === 'string' && result.error ? result.error : 'Computer Use desktop smoke reported failure')
  if (result.head !== plan.head) return fail(`Desktop smoke result head ${String(result.head ?? '(missing)')} does not match ${plan.head}`)
  if (result.runner !== 'cua') return fail('Desktop smoke result runner must be "cua"')
  if (typeof result.repository !== 'string' || !result.repository.trim() || plan.repository && result.repository !== plan.repository) {
    return fail(`Desktop smoke result repository must equal ${plan.repository ?? 'the current repository'}`)
  }
  const markers = Array.isArray(result.markers) ? result.markers.filter((marker): marker is string => typeof marker === 'string' && !!marker.trim()) : []
  const missing = DESKTOP_SMOKE_MARKERS.filter(marker => !markers.includes(marker))
  if (missing.length) return fail(`Desktop smoke AX markers missing: ${missing.join(', ')}`)
  if (typeof result.environmentPack !== 'string' || !result.environmentPack.trim()) return fail('Desktop smoke result must record the observed Environment Pack status')
  if (result.restored !== true) return fail('Desktop smoke did not confirm that the original app view/conversation was restored')
  if (!existsSync(plan.screenshotPath)) return fail(`Desktop smoke screenshot was not saved: ${plan.screenshotPath}`)
  try {
    if (!statSync(plan.screenshotPath).isFile() || statSync(plan.screenshotPath).size <= 0) return fail(`Desktop smoke screenshot is empty: ${plan.screenshotPath}`)
  } catch (error) {
    return fail(`Desktop smoke screenshot could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { required: true, ran: true, ok: true, ...shared, runner: 'cua',
    ...(typeof result.app === 'string' && result.app ? { app: result.app } : {}),
    ...(typeof result.windowId === 'string' && result.windowId ? { windowId: result.windowId } : {}),
    markers, environmentPack: result.environmentPack.trim(), evidencePath: plan.resultPath, screenshot: plan.screenshotPath,
    summary: `Computer Use observed ${typeof result.app === 'string' && result.app ? result.app : 'the desktop app'}${typeof result.windowId === 'string' && result.windowId ? ` (${result.windowId})` : ''}; Environment Pack ${result.environmentPack.trim()}` }
}
