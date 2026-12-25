// @vitest-environment jsdom
/**
 * The DSH Workspace group section that collects Worker Sessions under their project Workspace.
 * The test drives the plugin entry (`apply`) so the red baseline fails on its own assertion:
 * without the change there is no `sidebar.workspaces.group.section` registration at all.
 */
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { apply } from '../packages/dsh-superagent-client/src/index.tsx'
import { zh } from '../packages/dsh-superagent-client/src/locales.ts'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const WORKSPACE = 'w-state' as WorkspaceId
type Dict = typeof zh
const t = ((key: keyof Dict) => zh[key] ?? key) as never
const source = <T,>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} })
type Entry = { options: { name: string; id?: string }; component: ComponentType<Record<string, unknown>> }

interface SessionFixture { id: string; cwd?: string; title?: string; updatedAt?: number }
function session(value: SessionFixture) {
  return { displayTitle: value.id, running: false, blank: false, updatedAt: 1_000, retainedBy: {}, ...value }
}

function fixture(path: string, sessions: SessionFixture[]) {
  const entries: Entry[] = []
  const ctx = {
    slots: {
      inject: (_name: string, register: () => void) => register(),
      register: (options: Entry['options'], component: Entry['component']) => { entries.push({ options, component }); return () => {} },
    },
    locale: { register: () => () => {}, bind: () => t },
    effect: (effect: () => unknown) => { effect() },
    sessions: { list: source({
      ids: sessions.map(item => item.id),
      byId: Object.fromEntries(sessions.map(item => [item.id, session(item)])),
      phase: 'ready',
      projectionsBySession: {},
    }) },
    workspaces: { list: source({
      items: [{ workspaceId: WORKSPACE, path, title: 'superagent-prototype', sessionIds: [], createdAt: '', updatedAt: '' }],
      archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    }) },
    uiWorkspace: { openSession: vi.fn() },
    get: () => undefined,
  }
  apply(ctx as never)
  return { ctx, entries }
}

async function render(entry: Entry | undefined) {
  expect(entry).toBeDefined()
  const Component = entry!.component
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(<Component workspaceId={WORKSPACE} t={t} />) })
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return { container, dispose: () => { act(() => { root.unmount() }); container.remove() } }
}

it('registers a Workspace group section for Worker Sessions', () => {
  const { entries } = fixture('/srv/state', [])
  expect(entries.find(entry => entry.options.name === 'sidebar.workspaces.group.section')?.options.id).toBe('dsh-superagent.workers')
})

it('renders nothing for a Workspace that holds no Worker Sessions', async () => {
  const { entries } = fixture('/srv/state', [
    { id: 'orchestrator-abc', cwd: '/srv/state' },
    { id: 'plain-session', cwd: '/srv/state/work/fix-a' },
  ])
  const view = await render(entries.find(entry => entry.options.name === 'sidebar.workspaces.group.section'))
  expect(view.container.textContent).toBe('')
  view.dispose()
})

it('shows a default-collapsed Worker sessions group with the count under its project Workspace', async () => {
  const { ctx, entries } = fixture('/srv/state', [
    { id: 'orchestrator-abc', cwd: '/srv/state' },
    { id: 'worker-aaa', cwd: '/srv/state/work/fix-a', title: 'Fix the first thing', updatedAt: 2_000 },
    { id: 'worker-bbb', cwd: '/srv/state/work/fix-b', title: 'Fix the second thing', updatedAt: 3_000 },
    { id: 'worker-ccc', cwd: '/srv/other/work/fix-c', title: 'Rewritten elsewhere' },
  ])
  const view = await render(entries.find(entry => entry.options.name === 'sidebar.workspaces.group.section'))
  const toggle = view.container.querySelector<HTMLButtonElement>('.dsw-workers-toggle')!
  expect(toggle.textContent).toContain(zh['workers.title'])
  expect(toggle.textContent).toContain('2')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(view.container.querySelector('.dsw-workers-list')).toBeNull()

  await act(async () => { toggle.click() })
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const rows = [...view.container.querySelectorAll<HTMLButtonElement>('.dsw-worker-row')]
  expect(rows.map(row => row.querySelector('.dsw-worker-title')?.textContent)).toEqual(['Fix the second thing', 'Fix the first thing'])
  expect(view.container.textContent).not.toContain('Rewritten elsewhere')

  await act(async () => { rows[1]!.click() })
  expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('worker-aaa')
  view.dispose()
})
