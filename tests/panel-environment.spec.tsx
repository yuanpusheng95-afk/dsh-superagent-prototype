// @vitest-environment jsdom
// The Environment settings group: active pack overview, cases, candidate replay/approval, history and rollback controls.
import { expect, it } from 'vitest'
import { en, zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { usePanel, mount, remount, all, click, settle, text, at, find } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()
it('shows the active pack and cases, replays then approves a gate candidate, and can roll back a pack revision', async () => {
  const baseline = { revision: 0, createdAt: '2026-09-23T00:00:00Z', source: 'baseline' as const, rules: [], gates: [] }
  const rejected = { id: 'case-r', createdAt: '2026-09-23T00:00:00Z', kind: 'gate_rejected' as const, title: 'Rejected snapshot',
    summary: 'unit gate failed', tags: ['acceptance'], snapshot: { directory: '/w/t1', commit: '1111111111111111111111111111111111111111' } }
  const verified = { id: 'case-v', createdAt: '2026-09-23T00:01:00Z', kind: 'gate_verified' as const, title: 'Verified snapshot',
    summary: 'unit gate passed', tags: ['acceptance'], snapshot: { directory: '/w/t1', commit: '2222222222222222222222222222222222222222' } }
  const candidate = { id: 'cand-1', createdAt: '2026-09-23T00:02:00Z', updatedAt: '2026-09-23T00:02:00Z', title: 'Add lint gate',
    rationale: 'Catch this regression class.', proposal: { kind: 'gate' as const, gate: { id: 'lint', name: 'Lint', command: 'pnpm run lint', timeoutSeconds: 30 } },
    caseIds: ['case-r', 'case-v'], status: 'proposed' as const, replay: { status: 'not_run' as const, summary: 'Replay has not run.', results: [] } }
  server.environment = { pack: baseline, history: [baseline], cases: [verified, rejected], candidates: [candidate] }
  at({ page: 'settings', query: { group: 'environment' } })
  await mount()
  expect(text()).toContain(zh.envPackTitle)
  expect(text()).toContain(zh.envNoGatesTitle)
  expect(text()).toContain(zh.envMetricCases)
  expect(text()).toContain(zh.envGuardsTitle)
  expect(text()).toContain(zh.envTrailTitle)
  expect(text()).toContain(zh.envPendingTitle)
  expect(all('.dt-settings-link').map(link => link.textContent)).toContain(zh['settingsGroup.environment'])
  expect(document.querySelector('.dt-settings-link[aria-selected="true"]')?.textContent).toBe(zh['settingsGroup.environment'])
  await click(zh['envTab.cases'])
  expect(text()).toContain('Rejected snapshot')
  expect(text()).toContain('Verified snapshot')
  await click(zh.envBackOverview)
  await click(zh.envViewReplay)
  expect(text()).toContain('Add lint gate')
  expect(text()).toContain('pnpm run lint')
  await click(zh.envReplay)
  await settle()
  expect(server.environment.candidates[0]!.status).toBe('replay_passed')
  await click(zh.envApprove)
  await settle()
  expect(server.environment.pack.revision).toBe(1)
  expect(server.environment.pack.gates.map(gate => gate.id)).toEqual(['lint'])
  expect(all('.dt-settings-link').map(link => link.textContent)).toContain(zh['settingsGroup.environment'])
  await click(zh.envBackOverview)
  await click(zh['envTab.history'])
  expect(text()).toContain(zh.envHistoryTitle)
  expect(text()).toContain(zh.envHistoryActive)
  await click(zh.envRollback)
  await settle()
  expect(server.environment.pack.revision).toBe(2)
  expect(server.environment.pack.source).toBe('rollback')
  expect(server.environment.pack.rollbackOf).toBe(0)
})

it('organizes the active pack as a hero card with metric cards, a guards panel, a version trail and pending candidates', async () => {
  const baseline = { revision: 0, createdAt: '2026-09-22T00:00:00Z', source: 'baseline' as const, rules: [], gates: [] }
  const pack = { revision: 1, createdAt: '2026-09-23T00:00:00Z', source: 'candidate' as const, parentRevision: 0, candidateId: 'cand-1',
    rules: [{ id: 'rule-one', title: 'First rule', text: 'Keep every change tested.', enabled: true }],
    gates: [{ id: 'lint', name: 'Lint gate', command: 'pnpm run lint', timeoutSeconds: 42 }] }
  const candidate = { id: 'cand-2', createdAt: '2026-09-23T01:00:00Z', updatedAt: '2026-09-23T01:00:00Z', title: 'Add coverage gate',
    rationale: 'Coverage must not drop.', proposal: { kind: 'gate' as const, gate: { id: 'coverage', name: 'Coverage', command: 'pnpm test --coverage', timeoutSeconds: 60 } },
    caseIds: [], status: 'replay_passed' as const, replay: { status: 'passed' as const, summary: 'ok', results: [] } }
  server.environment = { pack, history: [baseline, pack], cases: [], candidates: [candidate] }
  at({ page: 'settings', query: { group: 'environment' } })
  await mount()
  expect(document.querySelector('.dt-env-revision')?.textContent).toBe('r1')
  expect(text()).toContain(zh.envActiveBadge)
  expect(all('.dt-env-hero-line .dt-env-badge').map(badge => badge.getAttribute('data-tone'))).toEqual(['brand', 'success'])
  expect(text()).toContain(zh.envScopeAll)
  expect(all('.dt-env-metric-value').map(value => value.textContent)).toEqual(['1', '1', '0', '1'])
  expect(document.querySelector('.dt-env-metric-value[data-muted]')).toBeNull()
  expect(text()).toContain('Lint gate')
  expect(text()).toContain('pnpm run lint')
  await click(find(`${zh.envMetricRules} 1`, '.dt-env-seg-btn'))
  expect(text()).toContain('First rule')
  expect(text()).toContain('Keep every change tested.')
  expect(all('.dt-env-version')).toHaveLength(2)
  expect(document.querySelector('.dt-env-version[data-active] .dt-env-version-name')?.textContent).toBe('r1')
  expect(text()).toContain(zh.envAllVersions)
  expect(all('.dt-env-pending-row')).toHaveLength(1)
  expect(text()).toContain('Add coverage gate')
  await click(zh.envReviewCandidate)
  expect(text()).toContain(zh.envCandidatesTitle)
  expect(text()).toContain('pnpm test --coverage')
  await click(zh.envBackOverview)
  expect(document.querySelector('.dt-env-revision')?.textContent).toBe('r1')
})

it('localizes built-in gate names in the active pack by gate id and keeps custom gate names as written', async () => {
  const pack = { revision: 1, createdAt: '2026-09-23T00:00:00Z', source: 'candidate' as const, rules: [], gates: [
    { id: 'red-check', name: 'Red-check: changed tests must fail on base', command: 'node scripts/red-check.mjs', timeoutSeconds: 600 },
    { id: 'custom-lint', name: 'Custom Lint Gate', command: 'pnpm run lint', timeoutSeconds: 30 },
  ] }
  server.environment = { pack, history: [pack], cases: [], candidates: [] }
  at({ page: 'settings', query: { group: 'environment' } })
  await mount()
  expect(all('.dt-env-row-name').map(item => item.textContent)).toEqual(['红测检查：变更的测试必须在基线上失败', 'Custom Lint Gate'])
  expect(all('.dt-env-row-code').map(item => item.textContent)).toEqual(['node scripts/red-check.mjs', 'pnpm run lint'])
  await remount(en)
  expect(all('.dt-env-row-name').map(item => item.textContent)).toEqual(['Red-check: changed tests must fail on base', 'Custom Lint Gate'])
})

it('shows the pending-candidate empty state and a muted zero count when nothing waits for review', async () => {
  const baseline = { revision: 0, createdAt: '2026-09-22T00:00:00Z', source: 'baseline' as const, rules: [], gates: [] }
  server.environment = { pack: baseline, history: [baseline], cases: [], candidates: [] }
  at({ page: 'settings', query: { group: 'environment' } })
  await mount()
  expect(text()).toContain(zh.envPendingEmptyTitle)
  expect(text()).toContain(zh.envPendingEmptyHint)
  expect(document.querySelector('.dt-env-metric-value[data-muted]')?.textContent).toBe('0')
  expect(all('.dt-env-version')).toHaveLength(1)
  expect(find(`${zh.envAllVersions} →`, '.dt-env-link')).toBeTruthy()
})
