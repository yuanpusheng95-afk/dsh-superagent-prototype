import { expect, it } from 'vitest'
import { desktopSmokeOptions, runningDesktopMain } from '../scripts/dsh-desktop-smoke.mjs'

it('detects only a desktop main process holding the single-instance lock', () => {
  const app = '/Applications/DeepSeek Harness.app'
  const ps = `11484 ${app}/Contents/MacOS/DeepSeek Harness\n11504 ${app}/Contents/Frameworks/DeepSeek Harness Helper (Renderer).app/Contents/MacOS/DeepSeek Harness Helper (Renderer) --type=renderer\n12330 ${app}/Contents/MacOS/DeepSeek Harness --expose-internals /x\n`
  expect(runningDesktopMain(app, ps)).toEqual([{ pid: 11484, command: `${app}/Contents/MacOS/DeepSeek Harness` }])
  expect(runningDesktopMain(app, '')).toEqual([])
})

it('accepts explicit desktop app/profile/seed overrides and preflight-only mode', () => {
  const options = desktopSmokeOptions(['--app', '/tmp/App.app', '--profile-dir', '/tmp/profile', '--seed-db', '/tmp/seed.sqlite', '--out-dir', '/tmp/out', '--timeout-seconds', '20', '--preflight-only'], {})
  expect(options).toEqual({ app: '/tmp/App.app', profile: '/tmp/profile', seed: '/tmp/seed.sqlite', outDir: '/tmp/out', timeoutSeconds: 20, preflightOnly: true })
})
