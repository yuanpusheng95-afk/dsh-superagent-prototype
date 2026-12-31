import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { desktopSmokeRequired, webUiSmokeRequired } from '../src/app/tester-ui.ts'
import { VerificationPlanSchema } from '../src/verification/plan.ts'
import { isolatedProfileBundles, uiSmokeTaskName } from '../scripts/dsh-web-smoke.mjs'

const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'deployments',
  'superagent-prototype-coding-lane', 'verification-plan.json'), 'utf8')))

it('requires the real browser layer for client UI changes and skips docs or server-only changes', () => {
  expect(webUiSmokeRequired(plan, ['packages/dsh-superagent-client/src/duty.tsx'])).toBe(true)
  expect(webUiSmokeRequired(plan, ['src/app/http.ts'])).toBe(true)
  expect(webUiSmokeRequired(plan, ['docs/007-architecture.md'])).toBe(false)
  expect(webUiSmokeRequired(plan, ['src/app/runtime.ts'])).toBe(false)
  expect(webUiSmokeRequired(plan, [])).toBe(false)
})

it('selects the Computer Use desktop layer at release only for desktop/Electron integration changes, not broad paths', () => {
  for (const path of ['package.json', 'cordis.patch.yml', 'src/app/runtime.ts', 'src/app/sessions.ts']) {
    expect(desktopSmokeRequired(plan, [path]), path).toBe(false)
  }
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/package.json'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/index.tsx'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/app.tsx'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/duty.tsx'])).toBe(false)
  expect(desktopSmokeRequired(plan, ['src/app/http.ts'])).toBe(false)
  expect(desktopSmokeRequired(plan, ['docs/007-architecture.md'])).toBe(false)
  expect(desktopSmokeRequired(plan, [])).toBe(false)
})

it('links the umbrella bundle and every packaged component into the isolated Web profile', () => {
  const root = join(import.meta.dirname, '..')
  const bundles = isolatedProfileBundles(root)
  expect(Object.keys(bundles)).toEqual(expect.arrayContaining(['dsh-superagent', 'dsh-superagent-client', 'dsh-superagent-tester',
    'dsh-superagent-review', 'dsh-superagent-merge', 'dsh-superagent-nightly']))
  for (const [name, path] of Object.entries(bundles)) expect(existsSync(path), name).toBe(true)
})

it('gives every isolated UI smoke run its own ego-browser task space', () => {
  expect(uiSmokeTaskName(100, 1)).toBe('DSH superagent isolated Web UI smoke 100-1')
  expect(uiSmokeTaskName(100, 2)).not.toBe(uiSmokeTaskName(100, 1))
})

it('reuses or creates a managed ego browser page instead of assuming task.page("p1") exists', () => {
  const script = readFileSync(join(import.meta.dirname, '..', 'scripts', 'dsh-web-smoke.mjs'), 'utf8')
  expect(script).toContain('(await task.pages())[0] ?? (await task.newPage())')
  expect(script).not.toContain('const page = task.page("p1");')
})
