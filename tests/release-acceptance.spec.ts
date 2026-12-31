import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi, type Mock } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { checkDesktopReleaseAcceptance, releaseAcceptanceRecords, recordMergedRelease, runDesktopReleaseSession, type ReleaseAcceptanceHost, type ReleaseGit, type ReleaseSessionInput, type ReleaseSessionRunner } from '../src/app/release-acceptance.ts'
import { appendReview, newReview } from '../src/reviews.ts'
import { screenshotPng } from './fixtures/screenshot.ts'
import { feishu, startRuntime } from './fixtures/host.ts'

const planPath = join(import.meta.dirname, '..', 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
const fixedNow = () => Date.parse('2026-12-31T00:00:00.000Z')

const gitRunner = (cwd: string): ReleaseGit => async args => {
  const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { encoding: 'utf8' })
  return { exitCode: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'release-acceptance-repo-'))
  const git = (args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { encoding: 'utf8' }).trim()
  git(['init', '-b', 'main'])
  writeFileSync(join(dir, 'README.md'), 'base\n')
  git(['add', '.']); git(['commit', '-m', 'base'])
  const base = git(['rev-parse', 'HEAD'])
  git(['update-ref', 'refs/remotes/origin/main', base])
  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), content)
    }
    git(['add', '-A']); git(['commit', '-m', message])
    const head = git(['rev-parse', 'HEAD'])
    git(['update-ref', 'refs/remotes/origin/main', head])
    return head
  }
  return { dir, git, base, commit }
}
const desktopChange = { 'packages/dsh-superagent-client/src/app.tsx': 'export const desktop = true\n' }
const docsChange = { 'docs/release.md': 'release notes\n' }

function makeSession(options: { cuaCalls?: number; screenshot?: Buffer; head?: string; verdict?: 'pass' | 'fail'; write?: boolean } = {}): Mock<ReleaseSessionRunner> {
  return vi.fn<ReleaseSessionRunner>(async (input: ReleaseSessionInput) => {
    const cuaCalls = options.cuaCalls ?? 2
    if (options.write !== false) {
      writeFileSync(input.screenshotPath, options.screenshot ?? screenshotPng())
      writeFileSync(input.resultPath, JSON.stringify({ ok: true, head: options.head ?? input.head, runner: 'cua', app: 'DSH Desktop',
        windowId: 'window-1', repository: input.repository, markers: ['简报', '工作', '来源', '标准与复盘'], environmentPack: 'r12 active', restored: true, error: null }))
    }
    const verdict = options.verdict ?? (cuaCalls > 0 ? 'pass' : 'fail')
    return { evidence: { verdict, summary: verdict === 'pass' ? 'desktop smoke observed' : 'session rejected', checks: ['desktop smoke'],
      failures: verdict === 'pass' ? [] : [cuaCalls > 0 ? 'screenshot/behavior mismatch' : 'cua_run_code was not called'] }, sessionId: 'release-session-1', cuaCalls }
  })
}

async function withHost(repo: ReturnType<typeof makeRepo>, runSession: ReleaseSessionRunner, extra: Partial<ReleaseAcceptanceHost> = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'release-acceptance-state-'))
  const store = new Store(join(stateDir, 'orchestrator.sqlite'))
  const health = { set: vi.fn() }
  const relay = vi.fn()
  const host: ReleaseAcceptanceHost = { store, root: repo.dir, stateDir, repository: 'acme/widgets', planPath, git: gitRunner(repo.dir), runSession, relay, health, now: fixedNow, ...extra }
  return { stateDir, store, health, relay, host }
}

it('refuses an unmerged feature checkout and never records it as deployed main', async () => {
  const repo = makeRepo()
  const { stateDir, store, health, host } = await withHost(repo, makeSession())
  try {
    repo.git(['checkout', '-b', 'feature'])
    writeFileSync(join(repo.dir, 'feature.txt'), 'not merged\n')
    repo.git(['add', '.']); repo.git(['commit', '-m', 'feature work'])
    const feature = repo.git(['rev-parse', 'HEAD'])
    repo.git(['update-ref', 'refs/remotes/origin/main', repo.base])
    expect(await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })).toBeUndefined()
    expect(store.get(KV.release.deployed)).toMatchObject({ commit: feature, mergedIntoMain: false })
    expect(store.get(KV.release.accepted)).toBeUndefined()
    expect(releaseAcceptanceRecords(store, feature)).toEqual([])
    expect(host.runSession).not.toHaveBeenCalled()
    expect(health.set).not.toHaveBeenCalled()
  } finally { store.close(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) }
})

it('records a deployed main baseline, skips non-desktop releases, and runs Computer Use acceptance for desktop integration releases', async () => {
  const repo = makeRepo()
  const session = makeSession({ cuaCalls: 2 })
  const { stateDir, store, health, host } = await withHost(repo, session)
  try {
    const baseline = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(baseline).toMatchObject({ head: repo.base, status: 'skipped', required: false })
    expect(baseline?.reason).toContain('baseline')
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: repo.base })
    expect(health.set).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'ready' }))
    expect(session).not.toHaveBeenCalled()

    const docs = repo.commit(docsChange, 'docs only')
    const skipped = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(skipped).toMatchObject({ head: docs, base: repo.base, status: 'skipped', required: false })
    expect(skipped?.reason).toContain('desktop-smoke is not selected')
    expect(skipped?.changedPaths).toEqual(['docs/release.md'])
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: docs })
    expect(session).not.toHaveBeenCalled()

    const desktop = repo.commit(desktopChange, 'desktop integration change')
    recordMergedRelease(store, { prNumber: 7, mergedHead: 'd'.repeat(40), mainSha: desktop }, fixedNow)
    const passed = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(passed).toMatchObject({ head: desktop, base: docs, status: 'passed', required: true, trigger: 'deploy',
      sessionId: 'release-session-1', cuaCalls: 2, runner: 'cua', environmentPack: 'r12 active', screenshotFormat: 'png' })
    expect(passed?.changedPaths).toEqual(['packages/dsh-superagent-client/src/app.tsx'])
    expect(passed?.markers).toEqual(['简报', '工作', '来源', '标准与复盘'])
    expect(passed?.evidencePath).toContain(join('release-desktop', desktop.slice(0, 12), 'dsh-desktop-release-result.json'))
    expect(existsSync(passed!.screenshot!)).toBe(true)
    expect(readFileSync(passed!.screenshot!)).toEqual(screenshotPng())
    expect(session).toHaveBeenCalledOnce()
    expect(session.mock.calls[0]![0]).toMatchObject({ head: desktop, base: docs, changedPaths: ['packages/dsh-superagent-client/src/app.tsx'] })
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: desktop })
    expect(store.get(KV.release.pending)).toBeUndefined()
    expect(health.set).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'ready', detail: expect.stringContaining('desktop acceptance passed') }))
    expect(health.set.mock.calls.some(([value]) => value.state === 'starting')).toBe(true)
  } finally { store.close(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) }
})

it('uses the merged main parent as the release base when no earlier accepted release exists', async () => {
  const repo = makeRepo()
  const session = makeSession()
  const { stateDir, store, host } = await withHost(repo, session)
  try {
    const desktop = repo.commit(desktopChange, 'desktop integration change')
    recordMergedRelease(store, { prNumber: 9, mergedHead: 'e'.repeat(40), mainSha: desktop }, fixedNow)
    const passed = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(passed).toMatchObject({ head: desktop, base: repo.base, status: 'passed' })
    expect(session.mock.calls[0]![0]).toMatchObject({ head: desktop, base: repo.base })
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: desktop })
    expect(store.get(KV.release.pending)).toBeUndefined()
  } finally { store.close(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) }
})

it('persists a failed release acceptance without accepting the deployment, alerts the main Session, and accepts after a real passing retry', async () => {
  const repo = makeRepo()
  const { stateDir, store, health, relay, host } = await withHost(repo, makeSession({ screenshot: Buffer.from('not-a-png'), cuaCalls: 2 }))
  try {
    await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    const desktop = repo.commit(desktopChange, 'desktop integration change')
    recordMergedRelease(store, { prNumber: 11, mergedHead: 'f'.repeat(40), mainSha: desktop }, fixedNow)
    const failed = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(failed).toMatchObject({ head: desktop, base: repo.base, status: 'failed', required: true, sessionId: 'release-session-1', cuaCalls: 2 })
    expect(failed?.error).toContain('not a valid image')
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: repo.base })
    expect(store.get(KV.release.pending)).toMatchObject({ mainSha: desktop })
    expect(health.set).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'error', detail: expect.stringContaining('desktop acceptance failed') }))
    expect(relay).toHaveBeenCalledOnce()
    expect(relay.mock.calls[0]![1]).toContain('desktop release acceptance FAILED')
    expect(relay.mock.calls[0]![1]).toContain('roll back')

    host.runSession = makeSession({ cuaCalls: 0 })
    const noCua = await checkDesktopReleaseAcceptance(host, { trigger: 'nightly' })
    expect(noCua).toMatchObject({ head: desktop, status: 'failed', trigger: 'nightly' })
    expect(noCua?.error).toContain('cua_run_code')
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: repo.base })

    host.runSession = makeSession({ cuaCalls: 1 })
    const passed = await checkDesktopReleaseAcceptance(host, { trigger: 'nightly' })
    expect(passed).toMatchObject({ head: desktop, status: 'passed', cuaCalls: 1, trigger: 'nightly' })
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: desktop })
    expect(store.get(KV.release.pending)).toBeUndefined()
    expect(health.set).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'ready' }))
    expect(releaseAcceptanceRecords(store, desktop).map(record => record.status)).toEqual(['failed', 'failed', 'passed'])
  } finally { store.close(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) }
})

it('runs automatically when the deployed runtime starts and persists the host decision', async () => {
  const repo = makeRepo()
  const desktop = repo.commit(desktopChange, 'desktop integration change')
  const stagingRoot = mkdtempSync(join(tmpdir(), 'release-acceptance-staging-'))
  const session = makeSession({ cuaCalls: 3 })
  const h = await startRuntime(store => {
    store.set(KV.release.accepted, { commit: repo.base, acceptanceId: 'baseline', at: '2026-12-30T00:00:00.000Z' })
  }, { release: { enabled: true, root: repo.dir, git: gitRunner(repo.dir), runSession: session, planPath, stagingRoot, timeoutMs: 10_000 } })
  try {
    await h.runtime.releaseAcceptanceIdle()
    expect(session).toHaveBeenCalledOnce()
    expect(releaseAcceptanceRecords(h.runtime.store, desktop)).toMatchObject([{ head: desktop, base: repo.base, status: 'passed', required: true, cuaCalls: 3 }])
    expect(h.runtime.store.get(KV.release.accepted)).toMatchObject({ commit: desktop })
    expect(h.runtime.health.release).toMatchObject({ state: 'ready', detail: expect.stringContaining('desktop acceptance passed') })
  } finally { await h.stop(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stagingRoot, { recursive: true, force: true }) }
})

it('alerts the main Session when automatic post-deploy release acceptance fails', async () => {
  const repo = makeRepo()
  const desktop = repo.commit(desktopChange, 'desktop integration change')
  const stagingRoot = mkdtempSync(join(tmpdir(), 'release-acceptance-staging-'))
  const h = await startRuntime(store => {
    store.set(KV.release.accepted, { commit: repo.base, acceptanceId: 'baseline', at: '2026-12-30T00:00:00.000Z' })
  }, { release: { enabled: true, root: repo.dir, git: gitRunner(repo.dir), runSession: makeSession({ cuaCalls: 0 }), planPath, stagingRoot, timeoutMs: 10_000 } })
  try {
    await h.runtime.releaseAcceptanceIdle()
    await h.runtime.idle()
    expect(releaseAcceptanceRecords(h.runtime.store, desktop)).toMatchObject([{ head: desktop, status: 'failed', cuaCalls: 0 }])
    expect(h.runtime.health.release).toMatchObject({ state: 'error', detail: expect.stringContaining('desktop acceptance failed') })
    expect(h.deliveries.mock.calls.some(([call]) => call.sessionId === h.runtime.masterId && call.text.includes('Post-merge desktop release acceptance FAILED'))).toBe(true)
  } finally { await h.stop(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stagingRoot, { recursive: true, force: true }) }
})

it('records a pending release from the real merge tool after a mechanical merge', async () => {
  const h = await startRuntime()
  const binDir = mkdtempSync(join(tmpdir(), 'release-merge-cli-'))
  const cli = join(binDir, 'gh-merge')
  const mergeSha = '1234567890abcdef1234567890abcdef12345678'
  writeFileSync(cli, `#!/bin/sh\necho "PR #12: superagent review verified; merged as ${mergeSha}"\nexit 0\n`, { mode: 0o755 })
  const previous = process.env.DSH_SUPERAGENT_MERGE_CLI
  process.env.DSH_SUPERAGENT_MERGE_CLI = cli
  try {
    const { ticket } = await h.acceptedTicket(feishu('41', '@bot prepare a change'))
    mkdirSync(ticket.execution!.directory!, { recursive: true })
    const head = 'a'.repeat(40)
    appendReview(h.runtime.store, newReview({ ticketId: ticket.id, prNumber: 12, head, verdict: 'approve', summary: 'Approved.', sessionId: h.runtime.masterId, hostAcceptanceId: 'accept-1' }))
    const result = await h.runTool(h.runtime.masterId, 'orchestrator_merge_pr', { ticket_id: ticket.id, head })
    expect(result).toMatchObject({ merged: true })
    expect(h.runtime.store.get(KV.release.pending)).toMatchObject({ prNumber: 12, mergedHead: head, mainSha: mergeSha })
  } finally {
    if (previous === undefined) delete process.env.DSH_SUPERAGENT_MERGE_CLI
    else process.env.DSH_SUPERAGENT_MERGE_CLI = previous
    await h.stop(); rmSync(binDir, { recursive: true, force: true })
  }
})

it('prompts the automatic Computer Use Session and counts real cua_run_code calls from its event log', async () => {
  const events = [
    { type: 'tool/call', data: { name: 'cua_run_code' } },
    { type: 'tool/call', data: { name: 'read' } },
    { type: 'tool/call', data: { name: 'cua_run_code' } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '{"verdict":"pass","summary":"desktop smoke ok","checks":["cua"],"failures":[]}' }] } } },
  ]
  const agent = { whenIdle: async () => {}, session: { snapshotEvents: () => events }, cancel: vi.fn() }
  const controller = { create: vi.fn(async () => ({ sessionId: 'release-1' })), resolveAgent: vi.fn(async () => ({ agent })),
    prompt: vi.fn(async (_input: { requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[] }, _signal: AbortSignal) => {}),
    rename: vi.fn(async () => {}) }
  const head = 'a'.repeat(40)
  const result = await runDesktopReleaseSession({ sessionController: controller, permissionPresets: { set: vi.fn() } } as never, {
    head, base: 'b'.repeat(40), changedPaths: ['packages/dsh-superagent-client/src/app.tsx'], repository: 'acme/widgets',
    stagingDir: '/tmp/stage', resultPath: '/tmp/stage/result.json', screenshotPath: '/tmp/stage/shot.png', root: '/tmp/repo',
  })
  expect(result).toMatchObject({ sessionId: expect.stringMatching(/^release-aaaaaaaa-/), cuaCalls: 2, evidence: { verdict: 'pass' } })
  const prompt = controller.prompt.mock.calls[0]![0].content[0]!.text
  expect(prompt).toContain('cua_run_code')
  expect(prompt).toContain('computer-use')
  expect(prompt).toContain('/tmp/stage/shot.png')
  expect(prompt).toContain(head)
  expect(prompt).toContain('packages/dsh-superagent-client/src/app.tsx')
})

it('clears staging artifacts between attempts and rejects a passing retry that produces no new evidence', async () => {
  const repo = makeRepo()
  const stagingRoot = mkdtempSync(join(tmpdir(), 'release-acceptance-staging-'))
  const hostCtx = await withHost(repo, makeSession({ cuaCalls: 2, verdict: 'fail' }), { stagingRoot })
  const { stateDir, store, host } = hostCtx
  try {
    await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    const desktop = repo.commit(desktopChange, 'desktop integration change')
    recordMergedRelease(store, { prNumber: 13, mergedHead: '1'.repeat(40), mainSha: desktop }, fixedNow)
    const failed = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(failed).toMatchObject({ head: desktop, status: 'failed', required: true })
    expect(failed?.error).toContain('Session verdict fail')
    const stagingDir = join(stagingRoot, desktop.slice(0, 12))
    expect(existsSync(join(stagingDir, 'dsh-desktop-release-result.json'))).toBe(true)
    expect(existsSync(join(stagingDir, 'dsh-desktop-release.png'))).toBe(true)
    // The first attempt wrote valid PNG/result staging files, but its Session verdict was fail. The retry writes nothing.
    host.runSession = makeSession({ cuaCalls: 2, verdict: 'pass', write: false })
    const retry = await checkDesktopReleaseAcceptance(host, { trigger: 'deploy' })
    expect(retry).toMatchObject({ head: desktop, status: 'failed', required: true, cuaCalls: 2, sessionId: 'release-session-1' })
    expect(retry?.error).toContain('was not written')
    expect(store.get(KV.release.accepted)).toMatchObject({ commit: repo.base })
    expect(store.get(KV.release.pending)).toMatchObject({ mainSha: desktop })
    expect(releaseAcceptanceRecords(store, desktop).map(record => record.status)).toEqual(['failed', 'failed'])
    expect(existsSync(join(stagingDir, 'dsh-desktop-release-result.json'))).toBe(false)
    expect(existsSync(join(stateDir, 'release-desktop', desktop.slice(0, 12), 'dsh-desktop-release-result.json'))).toBe(false)
  } finally { store.close(); rmSync(repo.dir, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }); rmSync(stagingRoot, { recursive: true, force: true }) }
})
