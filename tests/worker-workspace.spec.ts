/** The DSH Workspace that groups Worker Sessions under the state-directory Workspace: creation, placement, and accounting. */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Ticket } from '../src/core/index.ts'
import { WORKER_WORKSPACE_DIRECTORY, WORKER_WORKSPACE_TITLE, WorkerWorkspace } from '../src/app/worker-workspace.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function stateDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-worker-workspace-'))
  roots.push(root)
  return root
}
function workspace(id: string, directory = `/elsewhere/${id}`) {
  return {
    id, title: id, defaultEnvironmentId: `${id}-env`, sessionIds: [],
    attachSession: vi.fn(async (_sessionId: string) => {}),
    directory,
  }
}
const ticket = (id: string, startedAssignments: number) => ({
  id,
  assignments: Array.from({ length: startedAssignments }, () => ({ startedAt: '2026-12-29T00:00:00.000Z' })),
}) as unknown as Ticket

it('creates the Worker Workspace under the state directory and places it right after the project Workspace', async () => {
  const root = stateDir()
  const project = workspace('project', realpathSync(root))
  const sibling = workspace('sp-crm')
  const created = workspace('worker-group')
  const registry = {
    list: vi.fn(() => [project, sibling]),
    environments: { mainDirectory: vi.fn((environment: string) => environment === 'project-env' ? project.directory : `/elsewhere/${environment}`) },
    resolveByPath: vi.fn(async () => undefined),
    create: vi.fn(async () => created),
    insertBefore: vi.fn(async () => []),
    resolveBySession: vi.fn(),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await expect(group.ensure()).resolves.toBe(created)
  expect(existsSync(join(root, WORKER_WORKSPACE_DIRECTORY))).toBe(true)
  expect(registry.create).toHaveBeenCalledWith(join(root, WORKER_WORKSPACE_DIRECTORY), WORKER_WORKSPACE_TITLE)
  // Directly after the state-directory Workspace: before the Workspace that followed it.
  expect(registry.insertBefore).toHaveBeenCalledWith('worker-group', 'sp-crm')
})

it('shares one lookup and creation when concurrent ensure calls overlap', async () => {
  const root = stateDir()
  const pending = Promise.withResolvers<ReturnType<typeof workspace>>()
  const registry = {
    list: vi.fn(() => []),
    environments: { mainDirectory: vi.fn() },
    resolveByPath: vi.fn(async () => undefined),
    create: vi.fn(() => pending.promise),
    insertBefore: vi.fn(async () => []),
    resolveBySession: vi.fn(),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  const first = group.ensure()
  const second = group.ensure()
  await vi.waitFor(() => expect(registry.create).toHaveBeenCalled())
  expect(registry.create).toHaveBeenCalledTimes(1)
  expect(registry.resolveByPath).toHaveBeenCalledTimes(1)
  pending.resolve(workspace('worker-group'))
  const [a, b] = await Promise.all([first, second])
  expect(a).toBe(b)
  expect(a).toMatchObject({ id: 'worker-group', title: 'worker-group' })
})

it('appends the Worker Workspace when the project Workspace is the last one', async () => {
  const root = stateDir()
  const project = workspace('project', realpathSync(root))
  const registry = {
    list: vi.fn(() => [project]),
    environments: { mainDirectory: () => project.directory },
    resolveByPath: vi.fn(async () => undefined),
    create: vi.fn(async () => workspace('worker-group')),
    insertBefore: vi.fn(async () => []),
    resolveBySession: vi.fn(),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await group.ensure()
  expect(registry.insertBefore).toHaveBeenCalledWith('worker-group', undefined)
})

it('reuses a Workspace already registered for the Worker directory without retitling, moving or recreating it', async () => {
  const root = stateDir()
  const existing = workspace('existing-worker-group')
  const registry = {
    list: vi.fn(() => [existing]),
    environments: { mainDirectory: vi.fn(() => existing.directory) },
    resolveByPath: vi.fn(async () => existing),
    create: vi.fn(),
    insertBefore: vi.fn(),
    resolveBySession: vi.fn(),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await expect(group.ensure()).resolves.toBe(existing)
  expect(registry.create).not.toHaveBeenCalled()
  expect(registry.insertBefore).not.toHaveBeenCalled()
})

it('attaches the Worker Sessions of started Tickets at startup and skips unknown Sessions and unstarted Tickets', async () => {
  const root = stateDir()
  const groupWorkspace = workspace('worker-group')
  const attached: string[] = []
  groupWorkspace.attachSession.mockImplementation(async (sessionId: string) => {
    if (sessionId === 'worker-missing') throw new Error(`cannot validate session '${sessionId}': session persistence holds no such session`)
    attached.push(sessionId)
  })
  const registry = {
    list: vi.fn(() => [groupWorkspace]),
    environments: { mainDirectory: vi.fn(() => groupWorkspace.directory) },
    resolveByPath: vi.fn(async () => groupWorkspace),
    create: vi.fn(),
    insertBefore: vi.fn(),
    resolveBySession: vi.fn(),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await group.install([ticket('started', 1), ticket('queued', 0), ticket('missing', 1)])

  expect(attached).toEqual(['worker-started'])
  expect(groupWorkspace.attachSession.mock.calls.map(([sessionId]) => sessionId)).toEqual(['worker-started', 'worker-missing'])
})

it('leaves a Worker Session that another Workspace already accounts where it is', async () => {
  const root = stateDir()
  const registry = {
    list: vi.fn(() => []),
    environments: { mainDirectory: vi.fn() },
    resolveByPath: vi.fn(),
    create: vi.fn(),
    insertBefore: vi.fn(),
    resolveBySession: vi.fn(() => workspace('other-group')),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await group.attach('worker-owned')

  expect(registry.resolveByPath).not.toHaveBeenCalled()
  expect(registry.create).not.toHaveBeenCalled()
})

it('attaches a new Worker Session to the Worker Workspace', async () => {
  const root = stateDir()
  const groupWorkspace = workspace('worker-group')
  const registry = {
    list: vi.fn(() => [groupWorkspace]),
    environments: { mainDirectory: vi.fn(() => groupWorkspace.directory) },
    resolveByPath: vi.fn(async () => groupWorkspace),
    create: vi.fn(),
    insertBefore: vi.fn(),
    resolveBySession: vi.fn(() => undefined),
  }
  const group = new WorkerWorkspace({ workspaceRegistry: registry } as unknown as Context, root)

  await group.attach('worker-new')

  expect(groupWorkspace.attachSession).toHaveBeenCalledWith('worker-new')
})
