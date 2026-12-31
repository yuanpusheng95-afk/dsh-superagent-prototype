import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import * as desktopRelease from '../src/app/tester-desktop.ts'
import { VerificationPlanSchema } from '../src/verification/plan.ts'
import { screenshotPng } from './fixtures/screenshot.ts'

const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync('deployments/superagent-prototype-coding-lane/verification-plan.json', 'utf8')))
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)

it('plans post-merge desktop release acceptance only for desktop/Electron integration changes at the release phase', () => {
  expect(typeof desktopRelease.planDesktopRelease).toBe('function')
  const stateDir = mkdtempSync(join(tmpdir(), 'desktop-release-plan-'))
  try {
    const stagingDir = join(stateDir, 'staging')
    const release = desktopRelease.planDesktopRelease({ head, base, changedPaths: ['packages/dsh-superagent-client/src/index.tsx'], plan, stateDir, repository: 'acme/widgets', stagingDir })
    expect(release).toMatchObject({ required: true, head, base, repository: 'acme/widgets' })
    expect(release.resultPath).toBe(join(stagingDir, 'dsh-desktop-release-result.json'))
    expect(release.screenshotPath).toBe(join(stagingDir, 'dsh-desktop-release.png'))
    expect(release.artifactResultPath).toContain(join('release-desktop', 'aaaaaaaaaaaa', 'dsh-desktop-release-result.json'))
    const skipped = desktopRelease.planDesktopRelease({ head, changedPaths: ['src/app/runtime.ts'], plan, stateDir })
    expect(skipped).toMatchObject({ required: false, head })
    expect(skipped.resultPath).toBeUndefined()
    expect(desktopRelease.finalizeDesktopRelease(skipped, { cuaCalls: 0 })).toMatchObject({ required: false, ran: false, ok: true, head })
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})

it('keeps the Environment Pack aligned: desktop release rule present and desktop smoke is not an environment gate', () => {
  const pack = JSON.parse(readFileSync('deployments/superagent-prototype-coding-lane/environment-pack.json', 'utf8'))
  expect(pack.rules.map((rule: { id: string }) => rule.id)).toContain('desktop-smoke-release-acceptance')
  expect(pack.gates.map((gate: { id: string }) => gate.id)).toEqual(['repo-check', 'red-check', 'break-check', 'web-ui-smoke'])
})

it('validates trusted cua_run_code evidence, a real raster screenshot, markers and restoration for the exact deployed commit', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'desktop-release-validate-'))
  try {
    const stagingDir = join(stateDir, 'staging')
    const release = desktopRelease.planDesktopRelease({ head, base, changedPaths: ['packages/dsh-superagent-client/src/app.tsx'], plan, stateDir, repository: 'acme/widgets', stagingDir })
    expect(release.required).toBe(true)
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ required: true, ok: false, error: expect.stringContaining('was not written') })
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 0 })).toMatchObject({ ok: false, error: expect.stringContaining('cua_run_code') })
    writeFileSync(release.screenshotPath!, screenshotPng())
    const result = { ok: true, head, runner: 'cua', app: 'DeepSeek Harness', windowId: 'window-1', repository: 'acme/widgets',
      markers: ['简报', '工作', '来源', '标准与复盘', 'acme/widgets'], environmentPack: 'r12 active', restored: true, error: null }
    writeFileSync(release.resultPath!, JSON.stringify(result))
    const finalized = desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 2, sessionId: 'release-session-1' })
    expect(finalized).toMatchObject({ required: true, ran: true, ok: true, runner: 'cua', head, environmentPack: 'r12 active',
      sessionId: 'release-session-1', cuaCalls: 2, screenshotFormat: 'png' })
    expect(finalized.evidencePath).toContain(join('release-desktop', 'aaaaaaaaaaaa', 'dsh-desktop-release-result.json'))
    expect(finalized.screenshot).toContain(join('release-desktop', 'aaaaaaaaaaaa', 'dsh-desktop-release.png'))
    expect(readFileSync(finalized.evidencePath!, 'utf8')).toContain('"runner":"cua"')
    writeFileSync(release.resultPath!, JSON.stringify({ ...result, head: 'c'.repeat(40) }))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('does not match') })
    writeFileSync(release.resultPath!, JSON.stringify({ ...result, markers: ['简报', '工作'] }))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('AX markers missing') })
    writeFileSync(release.resultPath!, JSON.stringify({ ...result, restored: false }))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('restored') })
    writeFileSync(release.resultPath!, JSON.stringify(result))
    writeFileSync(release.screenshotPath!, Buffer.from('not-a-png'))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('not a valid image') })
    writeFileSync(release.screenshotPath!, screenshotPng(20, 20))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('too small') })
    writeFileSync(release.screenshotPath!, screenshotPng().subarray(0, 40))
    expect(desktopRelease.finalizeDesktopRelease(release, { cuaCalls: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('not a valid image') })
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
})
