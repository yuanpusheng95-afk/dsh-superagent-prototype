/**
 * Collapsible Worker Session subgroup contributed to one expanded DSH Workspace group through the
 * `sidebar.workspaces.group.section` slot. DSH's ui-workspace declares that slot once the core
 * extension point (docs/014-workspace-group-section-slot.md) is released; on an older DSH the
 * registration simply waits and the sidebar is unchanged.
 */
import { useMemo, useState, useSyncExternalStore } from 'react'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces, WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { when, type T } from './text.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /**
     * Additive body section of one expanded DSH Workspace group, rendered after that Workspace's
     * own Session rows. Declared by DSH's ui-workspace registration; entries read the owner's
     * Workspace identity and their own data through the global hooks.
     */
    'sidebar.workspaces.group.section': {
      kind: 'list'
      scope: 'root'
      owner: { readonly workspaceId: WorkspaceId }
    }
  }
}

/** Services the Worker subgroup reads; supplied by the plugin entry so the component stays testable. */
export interface WorkersDeps {
  sessions: Pick<ISessions, 'list'>
  workspaces: Pick<IWorkspaces, 'list'>
  openSession: (sessionId: SessionId) => void
}

/** A Worker Session is the Session its Ticket's Executor runs: its id is `worker-<ticket id>`. */
const WORKER_SESSION = /^worker-/
/** Whether `cwd` is inside the Workspace directory `path` (the state directory that holds `work/`). */
function withinWorkspace(cwd: string | undefined, path: string): boolean {
  if (!cwd) return false
  const root = path.replace(/[\\/]+$/, '')
  return cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}\\`)
}

/** Props the slot renderer hands the `sidebar.workspaces.group.section` entry once DSH declares it. */
export interface WorkersSectionProps {
  readonly workspaceId: WorkspaceId
  readonly t: T
}

/**
 * The default-collapsed Worker Session subgroup inside one DSH Workspace group: a toggle with the
 * count, then the Worker Sessions newest first. A row opens its Session in the main view.
 * Renders nothing for a Workspace that holds no Worker Sessions.
 */
export function WorkersSection({ workspaceId, t, deps }: WorkersSectionProps & { deps: WorkersDeps }) {
  const list = useSyncExternalStore(deps.sessions.list.subscribe, deps.sessions.list.getSnapshot) as SessionListState
  const snapshot = useSyncExternalStore(deps.workspaces.list.subscribe, deps.workspaces.list.getSnapshot) as WorkspaceSnapshot
  const path = snapshot.items.find(item => item.workspaceId === workspaceId)?.path
  const workers = useMemo(() => {
    if (!path) return []
    return list.ids
      .map(id => list.byId[id])
      .filter((session): session is NonNullable<typeof session> =>
        session !== undefined && WORKER_SESSION.test(session.id) && withinWorkspace(session.cwd, path))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [list, path])
  const [open, setOpen] = useState(false)
  if (!path || workers.length === 0) return null
  const language = t('lang')
  return (
    <div className="dsw-workers" data-workspace-id={workspaceId}>
      <button type="button" className="dsw-workers-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <svg className="dsw-workers-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 7l5 5-5 5" /></svg>
        <span className="dsw-workers-label">{t('workers.title')}</span>
        <span className="dsw-workers-count">{workers.length}</span>
      </button>
      {open && (
        <div className="dsw-workers-list" role="group" aria-label={t('workers.title')}>
          {workers.map(worker => (
            <button key={worker.id} type="button" className="dsw-worker-row" onClick={() => deps.openSession(worker.id)}>
              <span className="dsw-worker-dot" data-running={worker.running || undefined} aria-hidden="true" />
              <span className="dsw-worker-title">{worker.title?.trim() || worker.displayTitle || worker.id}</span>
              <span className="dsw-worker-time">{when(new Date(worker.updatedAt).toISOString(), language)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
