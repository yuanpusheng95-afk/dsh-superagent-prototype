/** The DSH Workspace that presents Worker Sessions as a default-collapsed group under the project Workspace. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { mkdirSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ticket } from '../core/index.ts'
import { workerSessionId } from '../executor/dsh.ts'

/** Display title of the group Workspace. */
export const WORKER_WORKSPACE_TITLE = 'Worker 会话'
/** Directory of the group Workspace under the state directory: a sibling of `work/`, so it contains no ticket worktree. */
export const WORKER_WORKSPACE_DIRECTORY = 'workers'

/**
 * Keeps the DSH Workspace that groups Worker Sessions. DSH 0.4 accounts a Session to a Workspace by id whatever
 * directory the Session runs in, so a Worker Session can sit in this group while its working directory stays its
 * ticket worktree. The group's directory is below the state directory, so Workspace Tree view nests it under the
 * state-directory Workspace, and a new registration is placed directly after that Workspace for the flat view.
 *
 * A Session that a Workspace accounts follows the Workspace's saved environment, and DSH grants the environment's
 * other directories as `workspace-write` roots. The group therefore owns only the empty `<stateDir>/workers`
 * directory: it must never name a ticket worktree or an ancestor of the worktrees, or Workers would write in
 * each other's worktrees.
 */
export class WorkerWorkspace {
  private ensuring?: Promise<Workspace>
  constructor(private readonly ctx: Context, private readonly stateDir: string) {}

  /** Directory of the group Workspace. */
  get directory(): string { return join(this.stateDir, WORKER_WORKSPACE_DIRECTORY) }

  /**
   * Ensures the group Workspace exists and returns it. A Workspace already registered for the directory is
   * reused with its title and position untouched; a new one is titled {@link WORKER_WORKSPACE_TITLE} and placed
   * directly after the state-directory Workspace. Concurrent calls share one lookup and creation.
   */
  ensure(): Promise<Workspace> {
    return this.ensuring ??= this.ensureOnce().finally(() => { this.ensuring = undefined })
  }

  private async ensureOnce(): Promise<Workspace> {
    const registry = this.ctx.workspaceRegistry
    mkdirSync(this.directory, { recursive: true })
    const existing = await registry.resolveByPath(this.directory)
    if (existing) return existing
    const created = await registry.create(this.directory, WORKER_WORKSPACE_TITLE)
    await this.placeAfterProject(created.id)
    return created
  }

  /** Ensures the group Workspace and accounts every Ticket's existing Worker Session to it; Sessions already accounted stay as they are. */
  async install(tickets: readonly Ticket[]): Promise<void> {
    const workspace = await this.ensure()
    for (const ticket of tickets) {
      if (ticket.assignments.some(assignment => assignment.startedAt)) await this.attachTo(workspace, workerSessionId(ticket.id))
    }
  }

  /**
   * Accounts one Worker Session to the group Workspace. A Session already accounted to a Workspace is left where
   * it is; a Ticket whose Assignment started but whose Session was never persisted is skipped (DSH refuses to
   * attach an unknown Session id).
   */
  async attach(sessionId: string): Promise<void> {
    if (this.ctx.workspaceRegistry.resolveBySession(sessionId as SessionId)) return
    await this.attachTo(await this.ensure(), sessionId)
  }

  private async attachTo(workspace: Workspace, sessionId: string): Promise<void> {
    if (this.ctx.workspaceRegistry.resolveBySession(sessionId as SessionId)) return
    try {
      await workspace.attachSession(sessionId as SessionId)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('holds no such session')) throw error
    }
  }

  /** Puts a newly created group Workspace directly after the state-directory Workspace in the durable display order. */
  private async placeAfterProject(id: WorkspaceId): Promise<void> {
    const registry = this.ctx.workspaceRegistry
    const projectDirectory = await realpath(this.stateDir).catch(() => this.stateDir)
    const others = registry.list().filter(workspace => workspace.id !== id)
    const project = others.find(workspace => registry.environments.mainDirectory(workspace.defaultEnvironmentId) === projectDirectory)
    if (!project) return
    const next = others[others.indexOf(project) + 1]
    await registry.insertBefore(id, next?.id)
  }
}
