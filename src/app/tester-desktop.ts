/** Post-merge Computer Use desktop release acceptance for a deployed main commit: selects the release layer and validates exact-commit evidence. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectVerificationLayers, type VerificationPlan } from '../verification/plan.ts'

export const DESKTOP_SMOKE_MARKERS = ['简报', '工作', '来源', '标准与复盘'] as const

export interface DesktopReleaseEvidence {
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

export interface DesktopReleasePlan {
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

export interface DesktopReleaseInput {
  head: string
  base?: string
  changedPaths: readonly string[]
  plan: VerificationPlan
  stateDir: string
  repository?: string
  stagingDir?: string
}

/** True when the active verification plan selects the Computer Use desktop layer for these changed paths at post-merge release acceptance. */
export function desktopSmokeRequired(plan: VerificationPlan, changedPaths: readonly string[]): boolean {
  const layer = selectVerificationLayers(plan, { phase: 'release', changedPaths: [...changedPaths] }).find(item => item.id === 'desktop-smoke')
  return layer?.kind === 'desktop-e2e' && layer.status === 'active'
}

/** Decide whether release acceptance applies to a deployed commit and reserve its exact-commit artifact paths (without deleting existing evidence). */
export function planDesktopRelease(input: DesktopReleaseInput): DesktopReleasePlan {
  const changedPaths = [...input.changedPaths]
  const shared = { head: input.head, ...(input.base ? { base: input.base } : {}), changedPaths }
  if (!desktopSmokeRequired(input.plan, changedPaths)) {
    return { required: false, ...shared, summary: 'desktop-smoke is not selected by the verification plan for this deployed change set' }
  }
  const artifactDir = join(input.stateDir, 'release-desktop', input.head.slice(0, 12))
  const stagingDir = input.stagingDir ?? join(tmpdir(), 'dsh-superagent-desktop-release', input.head.slice(0, 12))
  mkdirSync(artifactDir, { recursive: true })
  mkdirSync(stagingDir, { recursive: true })
  return { required: true, ...shared,
    ...(input.repository ? { repository: input.repository } : {}),
    artifactDir, stagingDir,
    resultPath: join(stagingDir, 'dsh-desktop-release-result.json'),
    screenshotPath: join(stagingDir, 'dsh-desktop-release.png'),
    artifactResultPath: join(artifactDir, 'dsh-desktop-release-result.json'),
    artifactScreenshotPath: join(artifactDir, 'dsh-desktop-release.png') }
}

/** Copy validated staging evidence into the durable state directory; the Computer Use sandbox may only write temp roots. */
function exportDesktopReleaseArtifacts(plan: DesktopReleasePlan): { resultPath?: string; screenshotPath?: string } {
  if (!plan.artifactDir || !plan.artifactResultPath || !plan.artifactScreenshotPath) return {}
  if (!plan.resultPath || !plan.screenshotPath || !existsSync(plan.resultPath) || !existsSync(plan.screenshotPath)) return {}
  mkdirSync(plan.artifactDir, { recursive: true })
  copyFileSync(plan.resultPath, plan.artifactResultPath)
  copyFileSync(plan.screenshotPath, plan.artifactScreenshotPath)
  return { resultPath: plan.artifactResultPath, screenshotPath: plan.artifactScreenshotPath }
}

/**
 * Validate the Computer Use desktop smoke recorded for a deployed commit. A pass requires an actual CUA runner result,
 * a non-empty screenshot, and result JSON bound to the exact deployed head.
 */
export function finalizeDesktopRelease(plan: DesktopReleasePlan, cuaCalls?: number): DesktopReleaseEvidence {
  const shared = { head: plan.head, ...(plan.base ? { base: plan.base } : {}), ...(plan.changedPaths ? { changedPaths: plan.changedPaths.slice(0, 200) } : {}) }
  if (!plan.required) return { required: false, ran: false, ok: true, ...shared, summary: plan.summary ?? 'desktop-smoke is not selected by the verification plan for this deployed change set' }
  const fail = (error: string): DesktopReleaseEvidence => {
    const evidencePath = plan.resultPath && existsSync(plan.resultPath) ? plan.resultPath : undefined
    const screenshot = plan.screenshotPath && existsSync(plan.screenshotPath) ? plan.screenshotPath : undefined
    return {
      required: true, ran: (cuaCalls ?? 0) > 0 || !!evidencePath || !!(plan.artifactResultPath && existsSync(plan.artifactResultPath)),
      ok: false, ...shared, runner: 'cua',
      ...(evidencePath ? { evidencePath } : {}),
      ...(screenshot ? { screenshot } : {}),
      summary: 'Computer Use desktop release acceptance did not produce valid evidence', error,
    }
  }
  if (cuaCalls !== undefined && cuaCalls <= 0) return fail('Computer Use tool (cua_run_code) was not invoked; desktop release acceptance cannot pass without actually operating the deployed app')
  if (!plan.resultPath || !plan.screenshotPath) return fail('Desktop release acceptance artifact paths were not prepared')
  if (!existsSync(plan.resultPath)) return fail(`Desktop release acceptance evidence was not written: ${plan.resultPath}`)
  let result: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(plan.resultPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('Desktop release acceptance result JSON must be an object')
    result = parsed as Record<string, unknown>
  } catch (error) {
    return fail(`Could not parse desktop release acceptance result ${plan.resultPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (result.ok !== true) return fail(typeof result.error === 'string' && result.error ? result.error : 'Computer Use desktop smoke reported failure')
  if (result.head !== plan.head) return fail(`Desktop release acceptance result head ${String(result.head ?? '(missing)')} does not match ${plan.head}`)
  if (result.runner !== 'cua') return fail('Desktop release acceptance result runner must be "cua"')
  if (typeof result.repository !== 'string' || !result.repository.trim() || plan.repository && result.repository !== plan.repository) {
    return fail(`Desktop release acceptance result repository must equal ${plan.repository ?? 'the current repository'}`)
  }
  const markers = Array.isArray(result.markers) ? result.markers.filter((marker): marker is string => typeof marker === 'string' && !!marker.trim()) : []
  const missing = DESKTOP_SMOKE_MARKERS.filter(marker => !markers.includes(marker))
  if (missing.length) return fail(`Desktop release acceptance AX markers missing: ${missing.join(', ')}`)
  if (typeof result.environmentPack !== 'string' || !result.environmentPack.trim()) return fail('Desktop release acceptance result must record the observed Environment Pack status')
  if (result.restored !== true) return fail('Desktop release acceptance did not confirm that the original app view/conversation was restored')
  if (!existsSync(plan.screenshotPath)) return fail(`Desktop release acceptance screenshot was not saved: ${plan.screenshotPath}`)
  try {
    if (!statSync(plan.screenshotPath).isFile() || statSync(plan.screenshotPath).size <= 0) return fail(`Desktop release acceptance screenshot is empty: ${plan.screenshotPath}`)
  } catch (error) {
    return fail(`Desktop release acceptance screenshot could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  let exported: { resultPath?: string; screenshotPath?: string }
  try { exported = exportDesktopReleaseArtifacts(plan) } catch (error) {
    return fail(`Desktop release acceptance artifacts could not be copied into state: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!exported.resultPath || !exported.screenshotPath) return fail('Desktop release acceptance result or screenshot was not available to export')
  return { required: true, ran: true, ok: true, ...shared, runner: 'cua',
    ...(typeof result.app === 'string' && result.app ? { app: result.app } : {}),
    ...(typeof result.windowId === 'string' && result.windowId ? { windowId: result.windowId } : {}),
    markers, environmentPack: result.environmentPack.trim(), evidencePath: exported.resultPath, screenshot: exported.screenshotPath,
    summary: `Computer Use observed ${typeof result.app === 'string' && result.app ? result.app : 'the desktop app'}${typeof result.windowId === 'string' && result.windowId ? ` (${result.windowId})` : ''}; Environment Pack ${result.environmentPack.trim()}` }
}
