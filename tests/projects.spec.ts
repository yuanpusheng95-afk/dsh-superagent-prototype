import { expect, it } from 'vitest'
import { ProjectConfigSchema, ProjectRegistry, ProjectSelection, ProjectSupervisor, WorkerQuota, projectScope, resolveProjectConfiguration } from '../src/projects.ts'
import { managementApiUrl, projectApiBasePath, setProjectApiBasePath } from '../src/client/api.ts'

const projects = [
  { id: 'coding', name: 'Coding lane', repository: 'acme/widgets', stateDir: '/tmp/dsh/projects/coding' },
  { id: 'fiction', name: 'Fiction workspace', stateDir: '/tmp/dsh/projects/fiction', enabled: false },
]

it('validates unique project ids and isolated state directories', () => {
  expect(ProjectConfigSchema.parse(projects).map(project => project.id)).toEqual(['coding', 'fiction'])
  expect(() => ProjectConfigSchema.parse([projects[0], { ...projects[1], id: 'coding' }])).toThrow('Duplicate project id')
  expect(() => ProjectConfigSchema.parse([projects[0], { ...projects[1], stateDir: projects[0]!.stateDir }])).toThrow('cannot share stateDir')
  expect(() => ProjectConfigSchema.parse([{ ...projects[0], stateDir: 'relative/path' }])).toThrow('stateDir must be an absolute path')
})

it('lists enabled projects by default, keeps disabled projects inspectable and does not expose mutable records', () => {
  const registry = new ProjectRegistry(projects)
  expect(registry.list().map(project => project.id)).toEqual(['coding'])
  expect(registry.list(true).map(project => project.id)).toEqual(['coding', 'fiction'])
  expect(registry.enabled('coding')).toBe(true)
  expect(registry.enabled('fiction')).toBe(false)
  expect(registry.require('coding').repository).toBe('acme/widgets')
  expect(() => registry.require('missing')).toThrow('Unknown project: missing')
  const copy = registry.require('coding')
  copy.name = 'mutated'
  expect(registry.require('coding').name).toBe('Coding lane')
})

it('builds stable project-scoped namespaced keys', () => {
  expect(projectScope('coding', 'ticket:123')).toBe('project:coding:ticket:123')
  expect(projectScope('fiction', 'ticket:123')).not.toBe(projectScope('coding', 'ticket:123'))
})

it('maps the legacy single-project configuration to the same project-aware shape', () => {
  expect(resolveProjectConfiguration({ stateDir: '/tmp/dsh/state' })).toEqual([
    { id: 'default', name: 'Default project', stateDir: '/tmp/dsh/state', enabled: true },
  ])
  expect(resolveProjectConfiguration({ projects }).map(project => project.id)).toEqual(['coding', 'fiction'])
  expect(() => resolveProjectConfiguration({})).toThrow('Either stateDir or a non-empty projects list is required')
})

it('selects only enabled projects for the active UI project', () => {
  const selection = new ProjectSelection(new ProjectRegistry(projects))
  expect(selection.current()?.id).toBe('coding')
  expect(selection.options()).toEqual([{ id: 'coding', name: 'Coding lane', repository: 'acme/widgets', stateDir: '/tmp/dsh/projects/coding', enabled: true, current: true }])
  expect(selection.select('coding').id).toBe('coding')
  expect(() => selection.select('fiction')).toThrow('Project is not selectable: fiction')
  expect(() => selection.select('missing')).toThrow('Project is not selectable: missing')
  expect(() => new ProjectSelection(new ProjectRegistry(projects), 'fiction')).toThrow('Project is not selectable: fiction')
  const multiple = new ProjectRegistry([{ id: 'coding', name: 'Coding', stateDir: '/tmp/coding' }, { id: 'fiction', name: 'Fiction', stateDir: '/tmp/fiction' }])
  const switching = new ProjectSelection(multiple, 'fiction')
  expect(switching.options().map(option => [option.id, option.current])).toEqual([['coding', false], ['fiction', true]])
})

it('starts enabled project runtimes once, lists them and stops them in reverse order', async () => {
  const registry = new ProjectRegistry(projects)
  const events: string[] = []
  const supervisor = new ProjectSupervisor(registry, {
    create(project) { events.push(`start:${project.id}`); return { id: project.id } },
    dispose(runtime) { events.push(`stop:${runtime.id}`) },
  })
  await supervisor.start()
  await supervisor.start()
  expect(supervisor.running).toBe(true)
  expect(supervisor.list().map(item => item.project.id)).toEqual(['coding'])
  expect(supervisor.require('coding')).toEqual({ id: 'coding' })
  expect(() => supervisor.require('fiction')).toThrow('Project runtime is not running: fiction')
  await supervisor.stop()
  expect(supervisor.running).toBe(false)
  expect(supervisor.list()).toEqual([])
  expect(events).toEqual(['start:coding', 'stop:coding'])
})

it('disposes already-created runtimes when another project fails to start', async () => {
  const full = new ProjectRegistry([{ id: 'one', name: 'One', stateDir: '/tmp/one' }, { id: 'two', name: 'Two', stateDir: '/tmp/two' }])
  const disposed: string[] = []
  const supervisor = new ProjectSupervisor(full, {
    create(project) { if (project.id === 'two') throw new Error('two failed'); return project.id },
    dispose(runtime) { disposed.push(runtime) },
  })
  await expect(supervisor.start()).rejects.toThrow('two failed')
  expect(supervisor.running).toBe(false)
  expect(supervisor.list()).toEqual([])
  expect(disposed).toEqual(['one'])
})

it('shares a FIFO worker quota across projects and releases slots idempotently', async () => {
  const quota = new WorkerQuota(2)
  const first = quota.tryAcquire('coding')!
  const second = quota.tryAcquire('fiction')!
  expect(quota.tryAcquire('coding')).toBeUndefined()
  expect(quota.snapshot()).toEqual({ limit: 2, inUse: 2, waiting: 0, byProject: { coding: 1, fiction: 1 } })
  const third = quota.acquire('coding')
  const fourth = quota.acquire('fiction')
  expect(quota.waiting).toBe(2)
  first(); first()
  const releaseThird = await third
  expect(releaseThird).toBeTypeOf('function')
  expect(quota.snapshot()).toEqual({ limit: 2, inUse: 2, waiting: 1, byProject: { coding: 1, fiction: 1 } })
  second()
  const releaseFourth = await fourth
  expect(quota.snapshot()).toEqual({ limit: 2, inUse: 2, waiting: 0, byProject: { coding: 1, fiction: 1 } })
  releaseFourth()
  expect(quota.snapshot()).toEqual({ limit: 2, inUse: 1, waiting: 0, byProject: { coding: 1 } })
  releaseThird()
  expect(quota.inUse).toBe(0)
})

it('removes an aborted waiter without taking a worker slot', async () => {
  const quota = new WorkerQuota(1)
  const release = quota.tryAcquire('coding')!
  const controller = new AbortController()
  const aborted = quota.acquire('fiction', controller.signal)
  controller.abort(new Error('cancelled'))
  await expect(aborted).rejects.toThrow('cancelled')
  expect(quota.waiting).toBe(0)
  expect(quota.inUse).toBe(1)
  release()
  expect(quota.inUse).toBe(0)
  await expect(quota.acquire('fiction', controller.signal)).rejects.toThrow('cancelled')
})

it('rejects non-positive worker quotas', () => {
  expect(() => new WorkerQuota(0)).toThrow('positive integer')
  expect(() => new WorkerQuota(1.5)).toThrow('positive integer')
})

it('switches the management client between the default and project-scoped API base paths', () => {
  expect(projectApiBasePath()).toBe('/orchestrator')
  expect(managementApiUrl('state')).toBe('/orchestrator/api/state')
  setProjectApiBasePath('coding')
  expect(projectApiBasePath()).toBe('/orchestrator/projects/coding')
  expect(managementApiUrl('state')).toBe('/orchestrator/projects/coding/api/state')
  setProjectApiBasePath()
  expect(managementApiUrl('state')).toBe('/orchestrator/api/state')
})
