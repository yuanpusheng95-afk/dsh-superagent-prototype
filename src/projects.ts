/** Multi-project configuration and stable scoped identifiers for one DSH superagent instance. */
import { z } from 'zod'

const Identifier = (label: string) => z.string().trim().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/, `${label} must be lowercase letters, digits and hyphens, starting with a letter`)

/** One independent repository workspace hosted by the same DSH process; each keeps its own state directory. */
export const ProjectDefinitionSchema = z.object({
  id: Identifier('Project id'),
  name: z.string().trim().min(1).max(120),
  repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, 'repository must be owner/name').optional(),
  stateDir: z.string().trim().min(1).max(1000).regex(/^\//, 'stateDir must be an absolute path'),
  enabled: z.boolean().default(true),
}).strict()
export type ProjectDefinition = z.infer<typeof ProjectDefinitionSchema>
export type ProjectOption = ProjectDefinition & { current: boolean }
export interface ProjectDirectoryView { current: string; projects: ProjectOption[] }

/** Ordered project list; ids and state directories must be unique so two projects can never share or lock one store. */
export const ProjectConfigSchema = z.array(ProjectDefinitionSchema).min(1).max(64).superRefine((projects, context) => {
  const ids = new Set<string>()
  const dirs = new Set<string>()
  for (const [index, project] of projects.entries()) {
    if (ids.has(project.id)) context.addIssue({ code: 'custom', path: [index, 'id'], message: `Duplicate project id: ${project.id}` })
    if (dirs.has(project.stateDir)) context.addIssue({ code: 'custom', path: [index, 'stateDir'], message: `Two projects cannot share stateDir: ${project.stateDir}` })
    ids.add(project.id)
    dirs.add(project.stateDir)
  }
})
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>

/** Stable namespace for project-scoped keys, tool arguments and event metadata. */
export function projectScope(projectId: string, key: string): string {
  return `project:${projectId}:${key}`
}

/** Management API base path for the single/default project or one project-scoped Runtime. */
export function orchestratorBasePath(projectId?: string): string {
  if (projectId === undefined || projectId === 'default') return '/orchestrator'
  if (!/^[a-z][a-z0-9-]*$/.test(projectId)) throw new Error(`Invalid project id for HTTP scope: ${projectId}`)
  return `/orchestrator/projects/${projectId}`
}

/** Read-only project registry used while runtimes still boot one project at a time. */
export class ProjectRegistry {
  private readonly projects: Map<string, ProjectDefinition>
  private readonly definitions: ProjectDefinition[]

  constructor(definitions: readonly z.input<typeof ProjectDefinitionSchema>[]) {
    this.definitions = ProjectConfigSchema.parse(definitions).map(project => ({ ...project }))
    this.projects = new Map(this.definitions.map(project => [project.id, project]))
  }

  list(includeDisabled = false): ProjectDefinition[] {
    return this.definitions.filter(project => includeDisabled || project.enabled).map(project => ({ ...project }))
  }

  get(id: string): ProjectDefinition | undefined {
    const project = this.projects.get(id)
    return project ? { ...project } : undefined
  }

  require(id: string): ProjectDefinition {
    const project = this.get(id)
    if (!project) throw new Error(`Unknown project: ${id}`)
    return project
  }

  enabled(id: string): boolean {
    return this.projects.get(id)?.enabled === true
  }
}

/**
 * Resolve the legacy single-project config (top-level stateDir) and the future projects list into one registry.
 * The legacy path becomes project `default`, so callers can use one project-aware interface during migration.
 */
export function resolveProjectConfiguration(input: { stateDir?: string; projects?: readonly z.input<typeof ProjectDefinitionSchema>[] }): ProjectDefinition[] {
  if (input.projects && input.projects.length > 0) return ProjectConfigSchema.parse(input.projects).map(project => ({ ...project }))
  if (!input.stateDir) throw new Error('Either stateDir or a non-empty projects list is required')
  return [ProjectDefinitionSchema.parse({ id: 'default', name: 'Default project', stateDir: input.stateDir })]
}

/** Current project choice for a management UI; only enabled projects are selectable. */
export class ProjectSelection {
  private selected: string | undefined

  constructor(private readonly registry: ProjectRegistry, initial?: string) {
    if (initial !== undefined) this.select(initial)
    else this.selected = registry.list()[0]?.id
  }

  current(): ProjectDefinition | undefined {
    return this.selected ? this.registry.get(this.selected) : undefined
  }

  select(id: string): ProjectDefinition {
    if (!this.registry.enabled(id)) throw new Error(`Project is not selectable: ${id}`)
    const project = this.registry.require(id)
    this.selected = id
    return project
  }

  /** Selectable projects with the current choice marked, in the order a project switcher should show them. */
  options(): ProjectOption[] {
    return this.registry.list().map(project => ({ ...project, current: project.id === this.selected }))
  }
}

/** Factory used by the future DSH plugin composition to mount one Runtime per project. */
export interface ProjectRuntimeHost<T> {
  create(project: ProjectDefinition): Promise<T> | T
  dispose?(runtime: T, project: ProjectDefinition): Promise<void> | void
}

export interface ManagedProject<T> {
  readonly project: ProjectDefinition
  readonly runtime: T
}

/**
 * Lifecycle coordinator for project-scoped runtimes. It owns only enabled project instances and cleans up already
 * created instances if a later project fails to start. It does not register Cordis services, Sources or HTTP routes
 * yet; the plugin composition will provide the factory and project-scoped route/router.
 */
export class ProjectSupervisor<T> {
  private readonly instances = new Map<string, ManagedProject<T>>()
  private active = false

  constructor(private readonly registry: ProjectRegistry, private readonly host: ProjectRuntimeHost<T>) {}

  get running(): boolean { return this.active }

  async start(): Promise<void> {
    if (this.active) return
    const created: ManagedProject<T>[] = []
    try {
      for (const project of this.registry.list()) {
        if (this.instances.has(project.id)) continue
        const runtime = await this.host.create(project)
        const instance = { project, runtime }
        this.instances.set(project.id, instance)
        created.push(instance)
      }
      this.active = true
    } catch (error) {
      for (const instance of created.reverse()) {
        this.instances.delete(instance.project.id)
        try { await this.host.dispose?.(instance.runtime, instance.project) } catch { /* preserve the startup error */ }
      }
      throw error
    }
  }

  async stop(): Promise<void> {
    const instances = [...this.instances.values()].reverse()
    this.instances.clear()
    this.active = false
    for (const instance of instances) await this.host.dispose?.(instance.runtime, instance.project)
  }

  get(id: string): T | undefined {
    return this.instances.get(id)?.runtime
  }

  require(id: string): T {
    const runtime = this.get(id)
    if (runtime === undefined) throw new Error(`Project runtime is not running: ${id}`)
    return runtime
  }

  list(): ManagedProject<T>[] {
    return [...this.instances.values()]
  }
}

/** One shared worker-slot budget for every project Runtime in the DSH process. */
export class WorkerQuota {
  private readonly waiters: { projectId: string; resolve: (release: () => void) => void; reject: (error: unknown) => void; signal?: AbortSignal; onAbort?: () => void }[] = []
  private used = 0
  private readonly perProject = new Map<string, number>()

  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('WorkerQuota limit must be a positive integer')
  }

  get inUse(): number { return this.used }
  get waiting(): number { return this.waiters.length }

  snapshot(): { limit: number; inUse: number; waiting: number; byProject: Record<string, number> } {
    return { limit: this.limit, inUse: this.used, waiting: this.waiters.length, byProject: Object.fromEntries(this.perProject) }
  }

  /** Take a free slot now, or return undefined when the shared limit is exhausted. */
  tryAcquire(projectId: string): (() => void) | undefined {
    if (this.used >= this.limit) return undefined
    return this.allocate(projectId)
  }

  /** Wait for the next shared slot, preserving FIFO order across projects; aborting removes the waiter without taking a slot. */
  acquire(projectId: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Worker slot acquisition was aborted'))
    if (this.used < this.limit) return Promise.resolve(this.allocate(projectId))
    return new Promise((resolve, reject) => {
      const waiter = { projectId, resolve, reject, ...(signal ? { signal } : {}) } as (typeof this.waiters)[number]
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter)
          if (index >= 0) this.waiters.splice(index, 1)
          reject(signal.reason ?? new Error('Worker slot acquisition was aborted'))
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.waiters.push(waiter)
    })
  }

  private allocate(projectId: string): () => void {
    this.used++
    this.perProject.set(projectId, (this.perProject.get(projectId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.used--
      const remaining = (this.perProject.get(projectId) ?? 1) - 1
      if (remaining > 0) this.perProject.set(projectId, remaining)
      else this.perProject.delete(projectId)
      this.drain()
    }
  }

  private drain(): void {
    while (this.used < this.limit && this.waiters.length > 0) {
      const waiter = this.waiters.shift()!
      if (waiter.onAbort && waiter.signal) waiter.signal.removeEventListener('abort', waiter.onAbort)
      if (waiter.signal?.aborted) {
        waiter.reject(waiter.signal.reason ?? new Error('Worker slot acquisition was aborted'))
        continue
      }
      waiter.resolve(this.allocate(waiter.projectId))
    }
  }
}
