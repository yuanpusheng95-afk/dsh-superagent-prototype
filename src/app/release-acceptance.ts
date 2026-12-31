/** Post-merge desktop release acceptance: observes the deployed main commit, selects release layers, runs Computer Use when required and persists host decisions. */
import type { Context } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { key } from '../core/index.ts'
import { KV } from '../kv.ts'
import type { Store } from './store.ts'
import { TESTER_PRESET } from './sessions.ts'
import { lastAssistantText, parseTesterVerdict } from './tester.ts'
import { DESKTOP_SMOKE_MARKERS, finalizeDesktopRelease, planDesktopRelease } from './tester-desktop.ts'
import { VerificationPlanSchema, type VerificationPlan } from '../verification/plan.ts'
import type { AcceptedRelease, DeployedCheckout, DeployedReleaseState, PendingRelease, ReleaseAcceptanceHost, ReleaseAcceptanceRecord, ReleaseAcceptanceTrigger, ReleaseGit, ReleaseSessionInput, ReleaseSessionResult, ReleaseSessionRunner } from './release-types.ts'
export type { AcceptedRelease, DeployedCheckout, DeployedReleaseState, PendingRelease, ReleaseAcceptanceHost, ReleaseAcceptanceRecord, ReleaseAcceptanceTrigger, ReleaseGit, ReleaseGitResult, ReleaseSessionEvidence, ReleaseSessionInput, ReleaseSessionResult, ReleaseSessionRunner } from './release-types.ts'

export function releaseAcceptanceRecords(store: Pick<Store, 'get'>, head: string): ReleaseAcceptanceRecord[] {
  return store.get(KV.release.records(head)) ?? []
}

/** Record a merged PR's main revision as pending post-deploy release acceptance; the next startup on that main commit runs it. */
export function recordMergedRelease(store: Pick<Store, 'set'>, input: { prNumber: number; mergedHead: string; mainSha: string }, now: () => number = Date.now): PendingRelease {
  if (!/^[0-9a-f]{40}$/.test(input.mainSha)) throw new Error(`recordMergedRelease needs the merged main commit SHA, got ${input.mainSha}`)
  const pending: PendingRelease = { prNumber: input.prNumber, mergedHead: input.mergedHead, mainSha: input.mainSha, at: new Date(now()).toISOString() }
  store.set(KV.release.pending, pending)
  return pending
}

/** Resolve the checkout's deployed commit and verify it is merged into main (origin/main, else local main). */
export async function observeDeployedCheckout(git: ReleaseGit): Promise<DeployedCheckout> {
  const commit = async (ref: string): Promise<{ sha?: string; error?: string }> => {
    const result = await git(['rev-parse', '--verify', `${ref}^{commit}`])
    const sha = result.stdout.trim()
    return result.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? { sha } : { error: result.error ?? (result.stderr || result.stdout).trim() }
  }
  const head = await commit('HEAD')
  if (!head.sha) return { ok: false, mergedIntoMain: false, error: `could not resolve deployed HEAD: ${head.error || 'unknown revision'}` }
  const branchResult = await git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : undefined
  let mainSha: string | undefined
  for (const ref of ['refs/remotes/origin/main', 'refs/heads/main', 'main']) {
    const resolved = await commit(ref)
    if (resolved.sha) { mainSha = resolved.sha; break }
  }
  if (!mainSha) return { ok: false, head: head.sha, ...(branch ? { branch } : {}), mergedIntoMain: false, error: 'main branch ref was not found (refs/remotes/origin/main or refs/heads/main)' }
  const ancestor = await git(['merge-base', '--is-ancestor', head.sha, mainSha])
  if (ancestor.exitCode === 0) return { ok: true, head: head.sha, ...(branch ? { branch } : {}), mainSha, mergedIntoMain: true }
  if (ancestor.exitCode === 1) return { ok: true, head: head.sha, ...(branch ? { branch } : {}), mainSha, mergedIntoMain: false }
  return { ok: false, head: head.sha, ...(branch ? { branch } : {}), mainSha, mergedIntoMain: false, error: `could not compare deployed HEAD with main: ${ancestor.error ?? (ancestor.stderr || ancestor.stdout).trim()}` }
}

export function buildDesktopReleasePrompt(input: ReleaseSessionInput): string {
  const resultShape = JSON.stringify({ ok: true, head: input.head, runner: 'cua', app: 'DeepSeek Harness', windowId: '<observed windowId>',
    repository: input.repository ?? '<repository>', markers: [...DESKTOP_SMOKE_MARKERS, input.repository ?? '<repository>'],
    environmentPack: '<observed Environment Pack status>', restored: true, error: null }, null, 2)
  return [
    'You are performing the automatic post-merge desktop release acceptance for the deployed main commit, not a pre-merge PR check.',
    `Deployed main commit under test: ${input.head}${input.base ? ` (release base: ${input.base})` : ''}`,
    `Changed desktop/Electron integration paths: ${input.changedPaths.join(', ')}`,
    'Do not modify repository source or test files; do not commit, push, merge or edit Tickets. Stay read-only on the live app and minimally disruptive.',
    'Before calling cua_run_code, load the skill named "computer-use" with the skill tool.',
    'Use cua_run_code to operate the currently running packaged DeepSeek Harness desktop app. Never start a second app instance, copy the app bundle, or switch the live profile. If no on-screen main window exists or Computer Use access is unavailable, fail honestly instead of fabricating evidence.',
    'Read the accessibility tree and screenshot first, capture the original view/conversation, invoke the Superagent sidebar entry with the least disruptive background action, and verify the four tab markers, repository context, Briefing summary and current Environment Pack status (read the active revision from the local state database with bash if not visible on the Briefing).',
    `Save the real window screenshot to ${input.screenshotPath} (for example by copying the path from the Computer Use screenshot result with node:fs/promises) and write the observed evidence JSON to ${input.resultPath}.`,
    `Evidence JSON shape (use observed values): ${resultShape}`,
    `The evidence head MUST equal the deployed commit ${input.head}; the screenshot must be the real complete PNG or WebP capture from the app, and the original app view/conversation must be visibly restored before restored is true.`,
    'You MUST invoke cua_run_code at least once; the host independently counts cua_run_code calls from this Session and validates the image content, markers and restoration.',
    'Finish with exactly one JSON verdict object and no prose outside it:',
    '{"verdict":"pass","summary":"concise evidence-backed conclusion","checks":["what you checked"],"failures":["specific failure; use [] on pass"]}',
  ].join('\n')
}

/** Run one release-acceptance DSH Session with Computer Use available; returns its verdict, Session id and counted cua_run_code calls. */
export async function runDesktopReleaseSession(ctx: Context, input: ReleaseSessionInput): Promise<ReleaseSessionResult> {
  const controller = (ctx as unknown as { sessionController: {
    create(input: { sessionId: string; cwd: string; agentPreset?: string }): Promise<{ sessionId: string }>
    resolveAgent(id: string): Promise<{ agent?: { whenIdle(): Promise<void>; session: { snapshotEvents(): readonly unknown[] }; cancel?(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void }; error?: unknown }>
    prompt(input: { requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[] }, signal: AbortSignal): Promise<unknown>
    rename(input: { sessionId: string; title: string }): Promise<unknown>
  } }).sessionController
  const sessionId = `release-${input.head.slice(0, 8)}-${Date.now().toString(36)}`
  await controller.create({ sessionId, cwd: input.root ?? process.cwd(), agentPreset: TESTER_PRESET })
  const resolved = await controller.resolveAgent(sessionId)
  if (!resolved.agent) throw new Error(`release acceptance Session could not be resolved: ${JSON.stringify(resolved.error ?? resolved)}`)
  const agent = resolved.agent
  try { (ctx as unknown as { permissionPresets?: { set?: (session: unknown, name: string) => void } }).permissionPresets?.set?.(agent.session, 'workspace-write') } catch { /* use deployment default */ }
  await controller.rename({ sessionId, title: `Desktop release acceptance — ${input.head.slice(0, 12)}` })
  const timeoutMs = input.timeoutMs ?? 600_000
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  await controller.prompt({ requestId: `release:${input.head}:${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: buildDesktopReleasePrompt(input) }] }, signal)
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    await Promise.race([agent.whenIdle(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`release acceptance Session did not finish within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs); timer.unref?.()
      if (input.signal) { onAbort = () => reject(new Error('release acceptance aborted because the host is stopping')); input.signal.addEventListener('abort', onAbort, { once: true }) }
    })])
  } catch (error) { try { agent.cancel?.({ kind: 'user' }, { keepInbox: false }) } catch { /* best effort */ } throw error }
  finally { if (timer) clearTimeout(timer); if (input.signal && onAbort) input.signal.removeEventListener('abort', onAbort) }
  const events = agent.session.snapshotEvents()
  const raw = lastAssistantText(events)
  if (!raw) throw new Error('release acceptance Session ended without an assistant verdict')
  const evidence = parseTesterVerdict(raw)
  const cuaCalls = events.filter(item => !!item && typeof item === 'object'
    && (item as { type?: unknown }).type === 'tool/call'
    && (item as { data?: { name?: unknown } }).data?.name === 'cua_run_code').length
  return { evidence, sessionId, cuaCalls }
}

function readVerificationPlan(host: Pick<ReleaseAcceptanceHost, 'root' | 'planPath'>): { plan?: VerificationPlan; error?: string } {
  const planPath = host.planPath ?? join(host.root, 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
  try { return { plan: VerificationPlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8'))) } }
  catch (error) { return { error: `could not read verification plan ${planPath}: ${error instanceof Error ? error.message : String(error)}` } }
}

/**
 * Observe the deployed checkout, select the release-phase verification layers and persist a release acceptance result.
 * Only a clean deployed commit that is already merged into main is evaluated; an unmerged feature checkout is never accepted.
 */
export async function checkDesktopReleaseAcceptance(host: ReleaseAcceptanceHost, options: { trigger?: ReleaseAcceptanceTrigger } = {}): Promise<ReleaseAcceptanceRecord | undefined> {
  const trigger = options.trigger ?? 'deploy'
  if (host.signal?.aborted) return undefined
  const now = () => new Date(host.now?.() ?? Date.now())
  const at = now().toISOString()
  const observed = await observeDeployedCheckout(host.git)
  const deployed: DeployedReleaseState = { commit: observed.head ?? 'unknown', ...(observed.branch ? { branch: observed.branch } : {}),
    ...(observed.mainSha ? { mainSha: observed.mainSha } : {}), mergedIntoMain: observed.ok && observed.mergedIntoMain, at, ...(observed.error ? { error: observed.error } : {}) }
  host.store.set(KV.release.deployed, deployed)
  if (!observed.ok || !observed.head || !observed.mergedIntoMain || !observed.mainSha) return undefined
  const head = observed.head
  const existing = releaseAcceptanceRecords(host.store, head)
  const latest = existing.at(-1)
  const accepted = host.store.get(KV.release.accepted)
  if (latest && (latest.status === 'passed' || latest.status === 'skipped')) {
    if (accepted?.commit !== head) host.store.set(KV.release.accepted, { commit: head, acceptanceId: latest.id, at: latest.at })
    return latest
  }
  if (accepted?.commit === head) return latest
  const nextId = () => key('release-acceptance', head, at, String(existing.length))
  const baseRecord = { head, changedPaths: [] as string[], trigger, at }
  const save = (record: ReleaseAcceptanceRecord) => {
    host.store.atomic(() => {
      const records = host.store.get(KV.release.records(head)) ?? []
      records.push(record)
      host.store.set(KV.release.records(head), records)
    })
  }
  const fail = (record: Omit<ReleaseAcceptanceRecord, 'id' | 'status' | 'at' | 'head' | 'trigger'>, error: string): ReleaseAcceptanceRecord => {
    const failed: ReleaseAcceptanceRecord = { ...record, id: nextId(), head, status: 'failed', at, trigger, error }
    save(failed)
    host.health?.set({ state: 'error', detail: `Release ${head.slice(0, 12)} desktop acceptance failed: ${error}`, at })
    host.relay?.(`release-acceptance:${head}:${failed.id}`,
      `Post-merge desktop release acceptance FAILED for deployed main ${head} (${failed.id}).\n${error}\nThe release is not accepted. Fix the deployed revision and redeploy, or roll back to the last accepted release before accepting it.`)
    return failed
  }
  const accept = (record: Omit<ReleaseAcceptanceRecord, 'id' | 'status' | 'at' | 'head' | 'trigger'> & { status: 'passed' | 'skipped' }, reason?: string): ReleaseAcceptanceRecord => {
    const acceptedRecord: ReleaseAcceptanceRecord = { ...record, id: nextId(), head, status: record.status, at, trigger, ...(reason ? { reason } : {}) }
    save(acceptedRecord)
    host.store.set(KV.release.accepted, { commit: head, acceptanceId: acceptedRecord.id, at })
    const pending = host.store.get(KV.release.pending)
    if (pending?.mainSha === head) host.store.delete(KV.release.pending)
    host.health?.set({ state: 'ready', detail: acceptedRecord.status === 'passed'
      ? `Release ${head.slice(0, 12)} desktop acceptance passed` : `Release ${head.slice(0, 12)} accepted: ${reason ?? 'desktop-smoke not selected'}`, at })
    return acceptedRecord
  }
  const isAncestor = async (older: string, newer: string) => (await host.git(['merge-base', '--is-ancestor', older, newer])).exitCode === 0
  let base = accepted?.commit && accepted.commit !== head && await isAncestor(accepted.commit, head) ? accepted.commit : undefined
  const pending = host.store.get(KV.release.pending)
  if (!base && pending?.mainSha === head) {
    const parent = await host.git(['rev-parse', '--verify', `${head}^1^{commit}`])
    const sha = parent.stdout.trim()
    if (parent.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha)) base = sha
  }
  if (!base) {
    return accept({ required: false, changedPaths: [], status: 'skipped', summary: 'Initial deployed main baseline recorded; no previous accepted release to compare' },
      'initial deployed main baseline recorded; no previous accepted release to compare')
  }
  const diff = await host.git(['diff', '--name-only', `${base}...${head}`])
  if (diff.exitCode !== 0) {
    return fail({ ...baseRecord, base, required: false, cuaCalls: 0 }, `could not list deployed changes ${base}...${head}: ${diff.error ?? ((diff.stderr || diff.stdout).trim() || 'git diff failed')}`)
  }
  const changedPaths = diff.stdout.split('\n').map(path => path.trim()).filter(Boolean)
  const loaded = readVerificationPlan(host)
  if (!loaded.plan) return fail({ ...baseRecord, base, changedPaths, required: false, cuaCalls: 0 }, loaded.error ?? 'verification plan could not be read')
  const stagingDir = join(host.stagingRoot ?? join(tmpdir(), 'dsh-superagent-desktop-release'), head.slice(0, 12))
  const releasePlan = planDesktopRelease({ head, base, changedPaths, plan: loaded.plan, stateDir: host.stateDir,
    ...(host.repository ? { repository: host.repository } : {}), stagingDir })
  if (!releasePlan.required) {
    return accept({ base, changedPaths, required: false, status: 'skipped', summary: releasePlan.summary }, releasePlan.summary ?? 'desktop-smoke is not selected for this deployed change set')
  }
  host.health?.set({ state: 'starting', detail: `Release ${head.slice(0, 12)} desktop Computer Use acceptance running`, at })
  let session: ReleaseSessionResult
  try {
    if (host.signal?.aborted) throw new Error('release acceptance aborted because the host is stopping')
    session = await host.runSession({ head, base, changedPaths, ...(host.repository ? { repository: host.repository } : {}),
      stagingDir: releasePlan.stagingDir!, resultPath: releasePlan.resultPath!, screenshotPath: releasePlan.screenshotPath!,
      ...(host.timeoutMs ? { timeoutMs: host.timeoutMs } : {}), ...(host.signal ? { signal: host.signal } : {}) })
  } catch (error) {
    if (host.signal?.aborted) return undefined
    return fail({ base, changedPaths, required: true, cuaCalls: 0, summary: 'Release acceptance Session failed' },
      `Computer Use release acceptance Session failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const verdictPassed = session.evidence.verdict === 'pass'
  const evidence = finalizeDesktopRelease(releasePlan, { cuaCalls: session.cuaCalls, sessionId: session.sessionId, exportArtifacts: verdictPassed })
  const failure = !evidence.ok ? (evidence.error ?? 'invalid Computer Use release acceptance evidence')
    : session.evidence.verdict !== 'pass' ? `Session verdict fail: ${session.evidence.failures.join('; ') || session.evidence.summary}` : undefined
  const evidenceFields = {
    base, changedPaths, required: true, sessionId: session.sessionId, cuaCalls: session.cuaCalls, runner: 'cua' as const,
    ...(evidence.markers ? { markers: evidence.markers } : {}), ...(evidence.environmentPack ? { environmentPack: evidence.environmentPack } : {}),
    ...(evidence.evidencePath ? { evidencePath: evidence.evidencePath } : {}), ...(evidence.screenshot ? { screenshot: evidence.screenshot } : {}),
    ...(evidence.screenshotFormat ? { screenshotFormat: evidence.screenshotFormat } : {}), ...(evidence.summary ? { summary: evidence.summary } : {}),
  }
  if (failure) return fail(evidenceFields, failure)
  return accept({ ...evidenceFields, status: 'passed' })
}
