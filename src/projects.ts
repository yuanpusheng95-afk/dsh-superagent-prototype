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
