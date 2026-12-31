import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { plannedRequiredLayers, selectVerificationLayers, VerificationPlanSchema, verificationGlob } from '../src/verification/plan.ts'

const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync('deployments/superagent-prototype-coding-lane/verification-plan.json', 'utf8')))

it('keeps the deployment verification plan valid and distinct by layer id', () => {
  expect(plan.layers.map(layer => layer.id)).toEqual(['repo-check', 'red-check', 'break-check', 'web-ui-smoke', 'desktop-smoke', 'live-github-smoke'])
  expect(() => VerificationPlanSchema.parse({ ...plan, layers: [plan.layers[0], plan.layers[0]] })).toThrow('Duplicate verification layer id')
})

it('selects layers by phase and changed path globs without dropping planned policy', () => {
  const ready = selectVerificationLayers(plan, { phase: 'ready', changedPaths: ['docs/011-copy-automerge-pilot.md'] })
  expect(ready.map(layer => layer.id)).toEqual(['repo-check'])
  const ui = selectVerificationLayers(plan, { phase: 'ready', changedPaths: ['packages/dsh-superagent-client/src/duty.tsx'] })
  expect(ui.map(layer => layer.id)).toEqual(['repo-check', 'web-ui-smoke'])
  expect(ui.find(layer => layer.id === 'web-ui-smoke')).toMatchObject({ status: 'active', gateId: 'web-ui-smoke' })
  expect(plannedRequiredLayers(ui)).toEqual([])
  for (const path of ['package.json', 'cordis.patch.yml', 'src/app/runtime.ts', 'src/app/sessions.ts']) {
    expect(selectVerificationLayers(plan, { phase: 'ready', changedPaths: [path] }).map(layer => layer.id)).toEqual(['repo-check'])
    expect(selectVerificationLayers(plan, { phase: 'release', changedPaths: [path] }).map(layer => layer.id)).toEqual([])
  }
  const release = selectVerificationLayers(plan, { phase: 'release', changedPaths: ['packages/dsh-superagent-client/src/index.tsx'] })
  expect(release.map(layer => layer.id)).toEqual(['web-ui-smoke', 'desktop-smoke'])
  expect(release.find(layer => layer.id === 'desktop-smoke')).toMatchObject({ status: 'active', kind: 'desktop-e2e', recipe: 'dsh-cua-current-desktop', phases: ['release', 'nightly'] })
  expect(plannedRequiredLayers(release)).toEqual([])
  expect(selectVerificationLayers(plan, { phase: 'release', changedPaths: ['packages/dsh-superagent-client/src/duty.tsx'] }).map(layer => layer.id)).toEqual(['web-ui-smoke'])
  const tests = selectVerificationLayers(plan, { phase: 'merge', changedPaths: ['tests/reviews.spec.ts'] })
  expect(tests.map(layer => layer.id)).toEqual(['repo-check', 'red-check'])
  const nightly = selectVerificationLayers(plan, { phase: 'nightly', changedPaths: ['src/app/sessions.ts'] })
  expect(nightly.map(layer => layer.id)).toEqual(['live-github-smoke'])
  const nightlyDesktop = selectVerificationLayers(plan, { phase: 'nightly', changedPaths: ['packages/dsh-superagent-client/src/app.tsx'] })
  expect(nightlyDesktop.map(layer => layer.id)).toEqual(['desktop-smoke', 'live-github-smoke'])
})

it('matches documented glob forms for nested and root-level paths', () => {
  expect(verificationGlob('src/**/*.ts').test('src/reviews.ts')).toBe(true)
  expect(verificationGlob('src/**/*.ts').test('src/app/tools/main.ts')).toBe(true)
  expect(verificationGlob('src/**/*.ts').test('docs/reviews.ts')).toBe(false)
  expect(verificationGlob('tests/*.spec.ts').test('tests/reviews.spec.ts')).toBe(true)
  expect(verificationGlob('tests/*.spec.ts').test('tests/fixtures/reviews.spec.ts')).toBe(false)
})
