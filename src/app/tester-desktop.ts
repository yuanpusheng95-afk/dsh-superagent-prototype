/** Computer Use desktop-app acceptance for the independent tester, bound to the exact head and retained artifacts. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
  stagingDir?: string
  resultPath?: string
  screenshotPath?: string
  artifactResultPath?: string
  artifactScreenshotPath?: string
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
  const stagingDir = join(tmpdir(), 'dsh-superagent-tester-desktop', input.ticketId.slice(0, 16), change.head.slice(0, 12))
  mkdirSync(artifactDir, { recursive: true })
  mkdirSync(stagingDir, { recursive: true })
  const resultPath = join(stagingDir, 'dsh-desktop-smoke-result.json')
  const screenshotPath = join(stagingDir, 'dsh-desktop-smoke.png')
  const artifactResultPath = join(artifactDir, 'dsh-desktop-smoke-result.json')
  const artifactScreenshotPath = join(artifactDir, 'dsh-desktop-smoke.png')
  for (const path of [resultPath, screenshotPath, artifactResultPath, artifactScreenshotPath]) rmSync(path, { force: true })
  return { required: true, head: change.head, ...(change.base ? { base: change.base } : {}), changedPaths: change.changedPaths,
    repository: input.repository, artifactDir, stagingDir, resultPath, screenshotPath, artifactResultPath, artifactScreenshotPath }
}

/** The tester's cua_run_code sandbox can write temp roots but not DSH state; copy validated staging artifacts into the durable state directory. */
function exportDesktopArtifacts(plan: TesterDesktopPlan): { resultPath?: string; screenshotPath?: string } {
  if (!plan.artifactDir || !plan.artifactResultPath || !plan.artifactScreenshotPath) return {}
  mkdirSync(plan.artifactDir, { recursive: true })
  const resultPath = plan.resultPath && existsSync(plan.resultPath) ? plan.artifactResultPath : undefined
  if (resultPath) copyFileSync(plan.resultPath!, plan.artifactResultPath)
  const screenshotPath = plan.screenshotPath && existsSync(plan.screenshotPath) ? plan.artifactScreenshotPath : undefined
  if (screenshotPath) copyFileSync(plan.screenshotPath!, plan.artifactScreenshotPath)
  return { ...(resultPath ? { resultPath } : {}), ...(screenshotPath ? { screenshotPath } : {}) }
}

/**
 * Validate the desktop smoke the tester performed through Computer Use. A pass requires an actual
 * `cua_run_code` invocation, a non-empty screenshot, and result JSON bound to the exact head.
 */
export function finalizeTesterDesktop(plan: TesterDesktopPlan, cuaCalls: number): TesterDesktopEvidence {
  const shared = { head: plan.head, ...(plan.base ? { base: plan.base } : {}), changedPaths: plan.changedPaths?.slice(0, 200) }
  if (!plan.required) return { required: false, ran: false, ok: true, ...shared, summary: plan.summary ?? 'desktop-smoke is not selected for this change set' }
  const fail = (error: string): TesterDesktopEvidence => {
    let exported: { resultPath?: string; screenshotPath?: string } = {}
    try { exported = exportDesktopArtifacts(plan) } catch { /* diagnostic export is best effort */ }
    const evidencePath = exported.resultPath ?? plan.resultPath
    return {
      required: true, ran: cuaCalls > 0 || !!(plan.resultPath && existsSync(plan.resultPath)) || !!(plan.artifactResultPath && existsSync(plan.artifactResultPath)),
      ok: false, ...shared, runner: 'cua',
      ...(evidencePath ? { evidencePath } : {}),
      ...(exported.screenshotPath ? { screenshot: exported.screenshotPath } : {}),
      summary: 'Computer Use desktop acceptance did not produce valid evidence', error,
    }
  }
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
  let exported: { resultPath?: string; screenshotPath?: string }
  try { exported = exportDesktopArtifacts(plan) } catch (error) {
    return fail(`Desktop smoke artifacts could not be copied into state: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!exported.resultPath || !exported.screenshotPath) return fail('Desktop smoke result or screenshot was not available to export')
  return { required: true, ran: true, ok: true, ...shared, runner: 'cua',
    ...(typeof result.app === 'string' && result.app ? { app: result.app } : {}),
    ...(typeof result.windowId === 'string' && result.windowId ? { windowId: result.windowId } : {}),
    markers, environmentPack: result.environmentPack.trim(), evidencePath: exported.resultPath, screenshot: exported.screenshotPath,
    summary: `Computer Use observed ${typeof result.app === 'string' && result.app ? result.app : 'the desktop app'}${typeof result.windowId === 'string' && result.windowId ? ` (${result.windowId})` : ''}; Environment Pack ${result.environmentPack.trim()}` }
}
