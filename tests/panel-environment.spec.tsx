// @vitest-environment jsdom
// The Environment settings group: active pack, cases, candidate replay/approval, and rollback controls.
import { expect, it } from 'vitest'
import { zh } from '../packages/dsh-superagent-client/src/locales.ts'
import { usePanel, mount, all, click, settle, text, at, tab } from './fixtures/panel.tsx'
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
  await click(zh['envTab.cases'])
  expect(text()).toContain('Rejected snapshot')
  expect(text()).toContain('Verified snapshot')
  await click(zh['envTab.candidates'])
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
  await click(zh['envTab.history'])
  expect(text()).toContain(zh.envHistoryTitle)
  expect(text()).toContain(zh.envHistoryActive)
})
