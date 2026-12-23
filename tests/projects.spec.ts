import { expect, it } from 'vitest'
import { ProjectConfigSchema, ProjectRegistry, ProjectSelection, projectScope, resolveProjectConfiguration } from '../src/projects.ts'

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
  expect(selection.select('coding').id).toBe('coding')
  expect(() => selection.select('fiction')).toThrow('Project is not selectable: fiction')
  expect(() => selection.select('missing')).toThrow('Project is not selectable: missing')
  expect(() => new ProjectSelection(new ProjectRegistry(projects), 'fiction')).toThrow('Project is not selectable: fiction')
})
