# 013 Post-merge desktop Computer Use release acceptance

For the single-project Coding lane, the desktop target is the **currently running packaged `/Applications/DeepSeek Harness.app`**. The plugin is already loaded there, and Computer Use operates that window directly. DSH Desktop has one Electron single-instance lock and fixed userData, so it cannot load an arbitrary PR head or start a second isolated instance. Desktop Computer Use is therefore **not a pre-merge gate**: it is release acceptance run by the deployed `main` runtime after the merge is deployed.

Do not switch the deployment checkout to a PR branch, copy the app bundle, change the live profile, or ask a person to restart the desktop app on a PR head for pre-merge acceptance.

## What blocks a PR

Before review and merge, the Coding lane requires:

- host acceptance through the Environment Pack: `repo-check` (install, typecheck, unit/integration tests and build), `red-check`, `break-check`, and `web-ui-smoke` when the Verification Plan selects it for client/HTTP changes;
- the isolated real-browser DSH Web smoke result when `web-ui-smoke` applies;
- independent tester evidence for the exact PR head, which covers the isolated Web smoke when selected and the request/diff audit. It never requires `cua_run_code` or desktop artifacts.

`orchestrator_review` approve and `orchestrator_merge_pr` do not require desktop evidence. See [012 Verification plans](012-verification-plans.md) for the layer model.

## When desktop release acceptance applies

The `desktop-smoke` layer is active only at the `release` and `nightly` phases and only for changes to the desktop/Electron integration entry points in the Verification Plan:

- `packages/dsh-superagent-client/package.json` — client plugin registration metadata loaded by the DSH host;
- `packages/dsh-superagent-client/src/index.tsx` — sidebar entry, main panel slot and Plugin Manager view registration in the DSH client shell;
- `packages/dsh-superagent-client/src/app.tsx` — the panel root rendered inside the DSH Desktop window.

Broad paths such as the root `package.json`, `cordis.patch.yml`, `src/app/runtime.ts` and `src/app/sessions.ts` no longer select `desktop-smoke`. Ordinary UI views and server/API changes are covered pre-merge by host acceptance and the isolated `web-ui-smoke` browser smoke; after merge they do not force a desktop Computer Use run.

## Automatic merge → deploy → acceptance flow

1. **Merge:** when the mechanical merge (`orchestrator_merge_pr` / `code-merge`) succeeds, the host parses the merged main commit SHA from the merge output (falling back to the GitHub `main` ref) and records a pending release in host state under `release:pending`.
2. **Deploy:** the operator deploys that merged `main` revision (`git pull && pnpm install && pnpm build`, then `scripts/dsh-superagent restart` or the equivalent DSH Desktop restart). Release acceptance always targets the deployed `main` commit, never a PR head.
3. **Automatic trigger:** on runtime startup the host resolves its deployed checkout's `HEAD` and verifies with `git merge-base --is-ancestor` that the commit is merged into `main` (`refs/remotes/origin/main`, otherwise `refs/heads/main`). A feature checkout that is not merged into `main` is refused and never recorded as accepted. The host records the observation under `release:deployed`.
4. **Selection:** the host compares the deployed commit with the last accepted release commit (or, for the first recorded release with a pending merge, the merge commit's first parent), lists changed paths with `git diff --name-only <base>...<head>`, reads the Verification Plan and selects the `release`-phase layers. If no earlier accepted release exists, the first deployment records a `skipped` baseline. If `desktop-smoke` is not selected, the host persists a `skipped` record, updates `release:accepted` and reports the release health as ready.
5. **Computer Use acceptance:** when `desktop-smoke` is selected, the host starts a dedicated automatic DSH Session with Computer Use available and the read-only tester preset. The Session must load the `computer-use` skill and use `cua_run_code` on the running packaged app without starting another instance or changing the live profile. It confirms:
   - AX markers `简报`, `工作`, `来源`, `标准与复盘`, the current repository context, the briefing summary and the current Environment Pack status (reading `environment:pack-revision` from local state with bash when not visible on the Briefing);
   - the original view/conversation is visibly restored afterwards.
6. **Trusted validation:** the host—not the Session or an operator CLI—validates the result. It requires at least one real `cua_run_code` tool call counted from the Session event log, result JSON bound to the exact deployed `head` with `runner: "cua"`, fresh staging artifacts produced by this attempt (staging files are cleared before each attempt), a real raster screenshot (complete PNG with valid chunk CRCs, dimensions and decompressed pixel-data length, or complete WebP with RIFF/chunk bounds and validated VP8/VP8L/ANMF frame data, at least `320×240`; header-only, truncated or arbitrary bytes are rejected), observed AX markers, Environment Pack status, matching repository and `restored: true`. Validated artifacts are copied from the temporary staging paths to `<stateDir>/release-desktop/<head-prefix>/`.
7. **Persistence and failure handling:** the result is stored under `release:acceptance:<head>` (`passed`, `failed` or `skipped`) and `release:accepted` advances only on `passed`/`skipped`. A failure records the concrete error, keeps the release unaccepted, sets the `release` health entry to `error`, and relays a message to the main Session telling it to fix the deployed revision or roll back to the last accepted release. Retries happen automatically on the next deploy/startup and on nightly runs.

The host state records and health are observable through `GET orchestrator/api/state` (the `release` health entry) and the state SQLite `kv` table (`release:deployed`, `release:accepted`, `release:pending`, `release:acceptance:<commit>`).

## Operator verification command

`scripts/desktop-release-acceptance.mjs` is a **read-only** status/verification command; it does not run Computer Use and cannot accept self-written evidence or screenshots:

```sh
node scripts/desktop-release-acceptance.mjs [--workdir <repo>] [--head <sha>] [--state-db <path>]
```

It resolves the checkout commit, requires a clean worktree, verifies the commit is merged into `main`, reads the host state database (`--state-db`, `SUPERAGENT_STATE_DB`, `GH_MERGE_STATE_DB` or the default live state path) and:

- exits 0 with `DSH_GATE_RESULT {"status":"skipped",...}` only when `release:deployed` and `release:accepted` match the deployed main commit and the host-recorded result is `skipped`;
- exits 0 as passed only when the host-recorded result is `passed` with a real `sessionId`, `cuaCalls > 0`, `runner: "cua"` and stored evidence/screenshot paths;
- exits non-zero when the commit is unmerged, the host has not recorded it as deployed/accepted, the recorded result failed, or trusted session evidence is missing—telling the operator to fix or roll back the deployed release.

## Historical evidence from 2026-12-23

The live packaged app (pid 11484, window 24633) opened Superagent on the `research` workspace and showed the four tabs, repository `yuanpusheng95-afk/dsh-superagent-prototype`, the briefing (`过去 24 小时，Superagent 接收了 28 条请求。现在没有需要你的事。`), `环境包 r10`, `4 个门禁 · 3 条规则 · 38 个案例`, and three pending candidates; the original chat session was restored afterwards. That observation was a pre-merge one-off before desktop smoke moved to post-merge release acceptance.

Artifacts:

- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.webp`
- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.json`

## Limits

- This is the current live profile/state, not an isolated profile or seeded DB.
- It verifies the currently deployed packaged Desktop app, not a ticket worktree's un-deployed code; host acceptance and the isolated `web-ui-smoke` remain the deterministic checks for PR heads.
- It does not verify restart persistence.
- It requires macOS Accessibility/Screen Recording permissions and an on-screen DSH Desktop window; if unavailable, the automatic Session fails and the release stays unaccepted until the operator fixes or rolls back.
- The original view must be restored after the smoke; avoid running it while a person is actively using the desktop window.
