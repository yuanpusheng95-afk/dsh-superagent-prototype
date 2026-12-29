# dsh-superagent-worker-workspace

Standalone DSH bundle component that groups Worker Sessions in the **Worker 会话** DSH Workspace under `<stateDir>/workers`. It injects the `orchestrator` service exposed by `dsh-superagent` and starts/stops the Runtime's Worker Workspace grouping on its own plugin lifecycle. Disabling it leaves new Worker Sessions ungrouped while keeping existing Workspace registrations and Ticket worktree isolation.
