# 013 Post-merge desktop Computer Use release acceptance

For the single-project Coding lane, the desktop target is the **currently running packaged `/Applications/DeepSeek Harness.app`**. The plugin is already loaded there, and Computer Use operates that window directly. DSH Desktop has one Electron single-instance lock and fixed userData, so it cannot load an arbitrary PR head or start a second isolated instance. Desktop Computer Use is therefore **not a pre-merge gate**: it is release acceptance run after the merged `main` revision is deployed.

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

## Release procedure

1. Merge the reviewed PR into `main`, then deploy that revision to the running checkout: `git pull && pnpm install && pnpm build`, followed by `scripts/dsh-superagent restart` (or the equivalent DSH Desktop restart). Release acceptance always targets the deployed `main` commit, never a PR head.
2. Select the release layers for the deployed change set relative to the previously accepted deployment:
   ```sh
   node scripts/desktop-release-acceptance.mjs --base <previously-deployed-sha>
   ```
   The command resolves `--head` (default `HEAD`) and requires the checkout at that commit with a clean worktree. It diffs `<base>...<head>`, parses the Verification Plan and selects `desktop-smoke` at the `release` phase. Optional flags: `--changed-paths a,b` for an explicit change set, `--plan <file>`, `--state-dir <dir>`, `--staging-dir <dir>`, `--repository owner/name` and `--workdir <repo>`.
3. If `desktop-smoke` is not selected, the command prints `DSH_GATE_RESULT {"status":"skipped",...}` and exits 0; no desktop evidence is needed.
4. If it is selected, the command reserves staging paths under the OS temporary directory (`dsh-superagent-desktop-release/<head-prefix>/`) and validates evidence recorded by Computer Use against the deployed commit. In a live DSH session with Computer Use (load the `computer-use` skill first):
   1. Get the current `com.deepseek.dsh` process and its on-screen main window. Never launch a second app instance; fail if no visible main window exists.
   2. Read the accessibility tree and screenshot first; keep the smoke read-only and use background actions rather than system mouse/keyboard when possible.
   3. Capture the original view/conversation title, invoke the `Superagent` sidebar button and wait for the panel.
   4. Confirm AX markers for the panel and deployed environment:
      - `简报`, `工作`, `来源`, `标准与复盘`;
      - the current repository context;
      - the briefing summary. If the Environment Pack status is not visible on the Briefing, read the active revision from the local state database (`environment:pack-revision`) with bash rather than scrolling through the panel.
   5. Save the screenshot and result JSON to the staging paths printed by the command (default `dsh-desktop-release.png` and `dsh-desktop-release-result.json` in that temporary directory). The JSON needs `ok`, the exact deployed `head`, `runner: "cua"`, observed `app`/`windowId`, `repository`, `markers`, `environmentPack`, `restored: true` and `error`. Computer Use's sandbox can write temp roots but not `~/.dsh/state`, so the trusted release-acceptance command validates the staging files and copies them to `~/.dsh/state/superagent-prototype/release-desktop/<head-prefix>/`.
   6. Restore the original chat session/view and verify its content is visible before setting `restored: true`.
   7. Rerun the release-acceptance command. It rejects missing or invalid evidence, a head mismatch, a non-CUA runner, missing AX markers, a missing Environment Pack status, an empty screenshot or unconfirmed restoration, and exits non-zero on failure.
5. On failure, immediately fix the deployed revision and redeploy, or roll back the deployment to the previous accepted release (`main` commit or release tag) before accepting the release. Never claim a pass without real Computer Use evidence; if accessibility permission or an on-screen window is unavailable, treat release acceptance as failed/blocked and resolve or roll back.

## Historical evidence from 2026-12-23

The live packaged app (pid 11484, window 24633) opened Superagent on the `research` workspace and showed the four tabs, repository `yuanpusheng95-afk/dsh-superagent-prototype`, the briefing (`过去 24 小时，Superagent 接收了 28 条请求。现在没有需要你的事。`), `环境包 r10`, `4 个门禁 · 3 条规则 · 38 个案例`, and three pending candidates; the original chat session was restored afterwards. That observation was a pre-merge one-off before desktop smoke moved to post-merge release acceptance.

Artifacts:

- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.webp`
- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.json`

## Limits

- This is the current live profile/state, not an isolated profile or seeded DB.
- It verifies the currently deployed packaged Desktop app, not a ticket worktree's un-deployed code; host acceptance and the isolated `web-ui-smoke` remain the deterministic checks for PR heads.
- It does not verify restart persistence.
- It requires macOS Accessibility/Screen Recording permissions and an on-screen DSH Desktop window; if unavailable, release acceptance fails closed instead of fabricating evidence.
- The original view must be restored after the smoke; avoid running it while a person is actively using the desktop window.
