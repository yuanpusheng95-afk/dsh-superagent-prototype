import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    writeFileSync(release.resultPath!, '{"stale":true}'); writeFileSync(release.screenshotPath!, screenshotPng())
    const retry = desktopRelease.planDesktopRelease({ head, base, changedPaths: ['packages/dsh-superagent-client/src/index.tsx'], plan, stateDir, repository: 'acme/widgets', stagingDir })
    expect(existsSync(retry.resultPath!)).toBe(false)
    expect(existsSync(retry.screenshotPath!)).toBe(false)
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

it('rejects header-only or truncated GIF/WebP screenshots instead of accepting declared dimensions', () => {
  expect(typeof desktopRelease.inspectScreenshotBytes).toBe('function')
  const gif = Buffer.alloc(13)
  gif.write('GIF89a', 0, 'ascii'); gif.writeUInt16LE(320, 6); gif.writeUInt16LE(240, 8); gif[10] = 0x80
  expect(desktopRelease.inspectScreenshotBytes(gif)).toMatchObject({ ok: false })
  expect(desktopRelease.inspectScreenshotBytes(gif.subarray(0, 10))).toMatchObject({ ok: false })
  const webp = Buffer.alloc(30)
  webp.write('RIFF', 0, 'ascii'); webp.writeUInt32LE(22, 4); webp.write('WEBP', 8, 'ascii'); webp.write('VP8X', 12, 'ascii')
  webp.writeUInt32LE(10, 16); webp[20] = 0; webp.writeUIntLE(319, 24, 3); webp.writeUIntLE(239, 27, 3)
  expect(desktopRelease.inspectScreenshotBytes(webp)).toMatchObject({ ok: false, error: expect.stringContaining('no image frame data') })
  expect(desktopRelease.inspectScreenshotBytes(webp.subarray(0, 25))).toMatchObject({ ok: false })
  const truncatedFrame = Buffer.concat([webp, Buffer.from('VP8 ', 'ascii'), Buffer.alloc(4)])
  truncatedFrame.writeUInt32LE(truncatedFrame.length - 8, 4)
  expect(desktopRelease.inspectScreenshotBytes(truncatedFrame)).toMatchObject({ ok: false })
  const valid = screenshotPng()
  expect(desktopRelease.inspectScreenshotBytes(valid)).toMatchObject({ ok: true, format: 'png', width: 320, height: 240 })
  expect(desktopRelease.inspectScreenshotBytes(valid.subarray(0, valid.length - 6))).toMatchObject({ ok: false })
})
