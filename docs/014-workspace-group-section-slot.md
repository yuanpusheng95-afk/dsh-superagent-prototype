# 014 Workspace group section slot: the DSH core extension point for Worker sessions

This document records the extension point that lets the DSH Workspace sidebar show Worker
Sessions as a default-collapsed **Worker 会话** subgroup of their project Workspace (issue #53,
plan B), instead of scattering them into the global **未分组** group. The operator decided
(issue #54) to add the extension point to DeepSeek Harness itself first rather than fork the
sidebar browser in this repository.

## Why a DSH core change is required

The deployed DeepSeek Harness 0.3.0-rc.4 (`@deepseek-ai/dsh-client-ui-workspace`) declares no
slot inside a Workspace group:

- `sidebar.workspaces` is a `single` slot occupied by ui-workspace's `WorkspaceBrowser`. Its
  declared children are only `sidebar.workspaces.directoryFlow`,
  `sidebar.workspaces.session.row.action`, `sidebar.session.row.leading`,
  `sidebar.session.row.trailing` and `sidebar.session.row.hover` (plus the Session menu item
  list owned by the Session context menu). None of them can add a section between or after a
  Workspace's own Session rows.
- The browser derives one group per `WorkspaceView` (`workspaceId`, `path`, `title`,
  `sessionIds`) plus the Ungrouped bucket. A Workspace only accounts Sessions whose recorded
  canonical `cwd` equals its `path` (`dsh-workspace`: `attachSession` /
  `candidateMatches`), and a Worker Session's `cwd` must stay its Ticket worktree because that
  directory is the `workspace-write` sandbox boundary. So a Worker Session cannot be attached
  to the state-directory Workspace, and the sidebar has no built-in session subgroup.

Taking over the whole `sidebar.workspaces` occupant would mean maintaining a fork of the
~2,000-line WorkspaceBrowser (search, watermark, drag ordering, dialogs, context menus,
toasts, access hooks). Issue #54 rejected that.

## The extension point

Add one root-scoped list slot to `@deepseek-ai/dsh-client-ui-workspace`:

```ts
/** Owner share of one expanded Workspace group's additive section. */
export interface WorkspaceGroupSectionOwnerProps {
  /** Workspace whose expanded group renders the section. */
  readonly workspaceId: WorkspaceId
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Additive section at the end of one expanded real Workspace group's body,
     * after that Workspace's own Session rows and their overflow control. Not
     * rendered for the Ungrouped bucket or while the group is folded. An entry
     * reads its own data through the global hooks and renders nothing when it
     * has nothing to add.
     */
    'sidebar.workspaces.group.section': {
      kind: 'list'
      scope: 'root'
      owner: WorkspaceGroupSectionOwnerProps
    }
  }
}
```

The occupant receives only `workspaceId`: it can resolve the Workspace through the global
`useWorkspaces` hook and render a collapsed group that nests naturally under the project
Workspace. The slot is additive (`list`), so several plugins can contribute sections; ordering
is the entries' `order`.

## Required DSH core change (against tag `dsh-v0.3.0-rc.4`)

Three files in `packages/client/ui-workspace/src/client/`:

1. **`contract/slots.ts`** — declare the owner props and the SlotMap entry above, and add the
   slot to `WorkspaceBrowserProps`:

   ```diff
     & PropsRenderSlots<
       | 'sidebar.workspaces.directoryFlow'
       | 'sidebar.workspaces.session.row.action'
   +   | 'sidebar.workspaces.group.section'
       | 'sidebar.session.row.trailing'
       | 'sidebar.session.row.leading'
       | 'sidebar.session.row.hover'
     >
   ```

2. **`index.ts`** — declare the child slot on the `sidebar.workspaces` registration:

   ```diff
         children: {
           'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
           'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
   +       'sidebar.workspaces.group.section': { kind: 'list', scope: 'root' },
           'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
           'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
           'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
         },
   ```

3. **`rows/WorkspaceBrowser.tsx`** — render the section at the end of each expanded real
   Workspace group's body, after the overflow button:

   ```tsx
           {collapsed.hiddenCount > 0 && (
             <button …>{sessionsExpanded ? t('sessions.collapse') : t('sessions.expand', { n: visible.hiddenCount })}</button>
           )}
   +       {group.expanded && group.workspaceId !== undefined && (
   +         <div className={css.groupSections} data-workspace-section={group.workspaceId}>
   +           {renderSlot('sidebar.workspaces.group.section', { workspaceId: group.workspaceId })}
   +         </div>
   +       )}
         </div>
       )
     }
   ```

   `renderGroup` already closes over `renderSlot` (it threads it to each Session row), and
   `GroupNode` carries `expanded` and `workspaceId`. Add one CSS-module rule for
   `.groupSections` if the section needs its own wrapper padding.

A regression test belongs in `packages/client/ui-workspace/tests/workspace-browser.client.spec.tsx`:
declare a test entry on `sidebar.workspaces.group.section`, expand a Workspace, and assert the
entry renders after that Workspace's Session rows and does not render for the Ungrouped bucket
or a folded Workspace.

## The superagent side (this repository)

`packages/dsh-superagent-client/src/workers.tsx` registers `dsh-superagent.workers` on that
slot through `ctx.slots.inject('sidebar.workspaces.group.section', …)`. `inject` waits for a
declaration, so on a DSH that does not declare the slot the registration is inert and the
sidebar is unchanged; once DSH ships the slot, the section appears without further changes.

The component:

- renders only in the Workspace whose directory contains the Worker Sessions' `cwd`
  (by default the state-directory Workspace, since Executor Sessions run in
  `<stateDir>/work/<ticket>`);
- lists Sessions whose id is `worker-<ticket id>` (`WORKER_SESSION`), newest first;
- is collapsed by default, shows the **Worker 会话** label and count, and opens a Session
  through `ctx.uiWorkspace.openSession` when a row is clicked.

Its unit tests live in `tests/sidebar-workers.spec.tsx`.

## What is still missing

The DSH core patch above must land in DeepSeek Harness and ship in an installed DSH build
before the Worker subgroup can be seen, screenshotted and accepted in the real sidebar. Until
then this repository's change is an incomplete draft, not a ready UI result.
