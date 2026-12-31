# dsh-superagent

> **Research prototype for reference only, not an official DeepSeek product.** This code grew out of our team's day-to-day development work, with much of the engineering done by coding agents. Treat it as research code, not production-ready software. It may still contain bugs, and its coding style and engineering practices may be inconsistent. Review and adapt it before using it in your own environment.
>
> We have adapted it for publication, so it is not identical to our internal version or the implementation described in *Exploring Super-agent Design: Towards a More Autonomous Agent System*. Some designs discussed in the article are directions for future development and are not implemented in this prototype.

dsh-superagent is a proactive coding agent for one GitHub repository, packaged as a bundle for [DeepSeek Harness](https://www.deepseek.com/en/harness/). It listens to GitHub and, optionally, Feishu. When someone who is allowed asks the agent for work, it opens a work item, works on it in its own agent session and directory, and answers in the original conversation, for example with a pull request. A web panel shows what needs a person.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** An agent that can act for a whole team can also waste a whole team's attention, so it acts only when asked or when a rule the team wrote allows it, and speaks only when someone must act or can use a result. [docs/000-philosophy.md](docs/000-philosophy.md) explains the principle and what it asks of the operator.

## Coding review loop

For code changes, a Worker reports ready rather than merging. The host Environment Pack gate verifies the exact PR head, and the existing superagent reviews the change and records its decision in the Ticket/DSH panel. The host then runs the mechanical merge only when both the verified acceptance and a recorded approval match that head. `main` is branch-protected: it requires an independent approving GitHub review (mirrored from the superagent approval), dismisses stale approvals on new pushes, and blocks force-pushes and deletion.

Pre-merge gates are host acceptance (`repo-check` including typecheck, unit/integration tests and build, `red-check`, `break-check`), the isolated real-browser DSH Web UI smoke when selected, and independent tester evidence. Desktop Computer Use smoke is not a PR gate: it is post-merge release acceptance on the deployed `main` app, selected only for desktop/Electron integration changes, triggered automatically by the deployed runtime on startup and persisted in host state, and a failure is fixed or rolled back immediately.

After a verified merge is confirmed, `code-merge` creates an idempotent, merge-scoped GitHub Release with tag `dsh-<YYYYMMDD>-<merge-sha8>` (the merge date and the first eight characters of the merge commit SHA). The release notes link the PR and record the superagent review, host acceptance, tested `main` SHA and required status. If release creation fails, the failure is logged and never undoes the already-confirmed merge.

Worker Sessions run in the DSH `workspace-write` sandbox and may write only their ticket worktree (plus the shared Git directory needed for commits and pushes), while the superagent host keeps broader access for host gates and merge tools.

Shared tool primitives and schemas for the main and Worker Sessions are defined in [`src/app/tools/tool.ts`](src/app/tools/tool.ts).

## Setup

Setup has many steps, so an agent does it with you. Ask your coding agent:

> Read SETUP.md in this repository and set up dsh-superagent with me.

It asks one short question at a time, shows the full plan once, and then installs and configures everything. [SETUP.md](SETUP.md) is what it follows.

## Documentation

Read the numbered documents in order; each builds only on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): manual setup, configuration, upgrades and troubleshooting
- [007 Architecture](docs/007-architecture.md)
- [008 Cookbook](docs/008-cookbook.md): adding a Source
- [009 Coding Environment Pack](docs/009-coding-environment.md): host-enforced acceptance gates, evidence, cases, replay, approval and rollback
- [010 Interface design](docs/010-interface-design.md): evidence-first visual direction and the Environment page design
- [012 Verification plans](docs/012-verification-plans.md): per-application verification policy, pre-merge host/browser evidence and post-merge desktop release acceptance
- [013 Post-merge desktop Computer Use release acceptance](docs/013-desktop-smoke-isolation.md): post-deploy Computer Use checks on the current packaged DSH Desktop app; no second app instance is started and no PR head is deployed

## Development

`pnpm check` runs the typecheck, the tests and the build.

## License

[MIT](LICENSE)
