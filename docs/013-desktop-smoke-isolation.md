# 013 Desktop smoke on the current DSH instance

For the single-project Coding lane, the desktop target is the **currently running packaged `/Applications/DeepSeek Harness.app`**. The plugin is already loaded there, and Computer Use operates that window directly. Do not spawn a second DSH Desktop process, copy the app bundle, or switch the live app profile for a smoke; DSH Desktop has one Electron single-instance lock and fixed userData.

The `desktop-smoke` Verification Plan layer is active for changes that touch `package.json`, `cordis.patch.yml`, `src/app/runtime.ts` or `src/app/sessions.ts`. The independent Tester Session has `cua_run_code` available and must use it for these changes; the runtime separately checks that the tool was called and that fresh per-head artifacts exist. The desktop acceptance Tester Session has a 900-second budget so it can finish both its independent API review and the live Computer Use checks; non-desktop acceptance keeps the 600-second default budget. That budget is read from the built `lib/` bundle when the Host starts, so after changing it rebuild the checkout and restart DSH before running acceptance; acceptance evidence is bound to its tested head, so push a new revision after the restart before reporting ready again.

## Procedure

1. Load the `computer-use` skill, then get the current `com.deepseek.dsh` process and its on-screen main window with Computer Use. Never launch a second app instance; fail if no visible main window exists.
2. Read the accessibility tree and screenshot first; keep the smoke read-only and use background actions rather than system mouse/keyboard when possible.
3. Capture the original view/conversation title, invoke the `Superagent` sidebar button, and wait for the panel.
4. Confirm AX markers for the panel and target environment:
   - `简报`, `工作`, `来源`, `标准与复盘`;
   - the current repository context;
   - the briefing summary. If the Environment Pack status is not visible on the Briefing, read the active revision from the local state database (`environment:pack-revision`) with bash rather than scrolling through the panel.
5. Save the screenshot and `dsh-desktop-smoke-result.json` to the per-run `/tmp/dsh-superagent-tester-desktop/<ticket-prefix>/<head-prefix>/` staging paths supplied in the Tester prompt (`dsh-desktop-smoke.png` and `dsh-desktop-smoke-result.json`). The JSON needs `ok`, exact `head`, `runner: "cua"`, observed `app`/`windowId`, `repository`, `markers`, `environmentPack`, `restored: true` and `error`. After the tester finishes, the trusted Runtime validates the staging artifacts and copies them to `~/.dsh/state/superagent-prototype/tester-desktop/<ticket-prefix>/<head-prefix>/`; the `cua_run_code` sandbox cannot write directly under `~/.dsh/state`.
6. Restore the original chat session/view and verify its content is visible before setting `restored: true`.
7. Finish with the normal tester verdict JSON. The runtime rejects the test if `cua_run_code` was not called, if the result head mismatches, if a required AX marker is missing, if the screenshot is missing/empty, or if restoration is unconfirmed.

## Evidence from 2026-12-23

The live packaged app (pid 11484, window 24633) opened Superagent on the `research` workspace and showed the four tabs, repository `yuanpusheng95-afk/dsh-superagent-prototype`, the briefing (`过去 24 小时，Superagent 接收了 28 条请求。现在没有需要你的事。`), `环境包 r10`, `4 个门禁 · 3 条规则 · 38 个案例`, and three pending candidates; the original chat session was restored afterwards.

Artifacts:

- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.webp`
- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.json`

## Limits

- This is the current live profile/state, not an isolated profile or seeded DB.
- It verifies the currently loaded packaged Desktop app, not the ticket worktree's un-deployed code; the isolated `web-ui-smoke` remains the deterministic check for ticket-head client changes.
- It does not verify restart persistence.
- It requires macOS Accessibility/Screen Recording permissions and an on-screen DSH Desktop window; if unavailable, the tester fails closed instead of fabricating evidence.
- The original view must be restored after the smoke; avoid running this layer while a person is actively using the desktop window.
