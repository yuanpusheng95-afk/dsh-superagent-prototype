# 013 Desktop smoke on the current DSH instance

For the single-project Coding lane, the desktop target is the **currently running packaged `/Applications/DeepSeek Harness.app`**. The plugin is already loaded there, and Computer Use operates that window directly. Do not spawn a second DSH Desktop process, copy the app bundle, or switch the live app profile for a smoke; DSH Desktop has one Electron single-instance lock and fixed userData.

## Procedure

1. Get the current `com.deepseek.dsh` process and its on-screen main window with Computer Use.
2. Read the accessibility tree and screenshot first; keep the smoke read-only.
3. Invoke the `Superagent` sidebar button.
4. Confirm AX markers for the panel and target environment:
   - `简报`, `工作`, `来源`, `标准与复盘`;
   - the current repository context;
   - the briefing summary and current Environment Pack status.
5. Save a screenshot and an evidence JSON under `~/.dsh/state/superagent-prototype/e2e-artifacts/`.
6. Restore the original chat session when finished.

## Evidence from 2026-12-23

The live packaged app (pid 11484, window 24633) opened Superagent on the `research` workspace and showed the four tabs, repository `yuanpusheng95-afk/dsh-superagent-prototype`, the briefing (`过去 24 小时，Superagent 接收了 28 条请求。现在没有需要你的事。`), `环境包 r10`, `4 个门禁 · 3 条规则 · 38 个案例`, and three pending candidates; the original chat session was restored afterwards.

Artifacts:

- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.webp`
- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.json`

## Limits

- This is the current live profile/state, not an isolated profile or seeded DB.
- It does not verify restart persistence.
- It is a planned Computer Use/manual evidence layer, not an automated required gate. The active automated browser gate remains `web-ui-smoke`.
