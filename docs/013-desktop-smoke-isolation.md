# 013 Desktop smoke isolation

The DSH Coding lane already has an isolated browser E2E (`web-ui-smoke`, active in Environment Pack r10) and a one-off Computer Use observation of the current desktop app. A repeatable **Desktop App Smoke** needs a second, isolated DSH Desktop instance; the live instance cannot be used for profile, seed or restart-persistence checks.

## Current blocker

DSH Desktop uses Electron's application single-instance lock. Launching the app again against a temporary `DSH_HOME` did not create a second process because the Electron `userData` directory was still shared with the live instance. The app also rejected a `--user-data-dir` argument as an unsupported option. Copying the signed app and changing its ASAR/package identity was tested and rejected as a path for a maintained test harness: the modified bundle did not start reliably, and re-signing a 1 GB app is not a safe test boundary.

DSH Computer Use itself is capable of driving the desktop app once a separate instance exists: invoking the `Superagent` sidebar button on the live app opened the seeded Ticket detail and exposed the host acceptance, four active gate ids and the superagent review through AX. That run is recorded as `dsh-desktop-live-smoke.json` under `~/.dsh/state/superagent-prototype/e2e-artifacts/`; it is not an isolated Desktop Smoke.

## Required DSH Desktop contract

DSH Desktop should support an explicit Electron user-data directory for test instances. Before calling `app.requestSingleInstanceLock()` or reading `app.getPath("userData")`, resolve an environment variable such as `DSH_DESKTOP_USER_DATA_DIR` and apply it:

```ts
const isolatedUserData = process.env.DSH_DESKTOP_USER_DATA_DIR
if (isolatedUserData) {
  app.setPath("userData", resolve(isolatedUserData))
}
```

Requirements for the contract:

- the override is set before the single-instance lock and before any desktop settings/cache read;
- an unset or blank variable keeps the current default userData and current single-instance behaviour;
- the path is used only by the process that receives the environment variable; callers create the directory under a temporary root;
- `DSH_HOME` continues to select the profile and plugin state, independently of Electron userData;
- a desktop test can therefore run the original signed app with a temporary `DSH_HOME`, temporary `DSH_DESKTOP_USER_DATA_DIR` and temporary plugin `stateDir`, without touching the live DSH instance.

Acceptance checks for the DSH change should include: two instances with distinct `DSH_HOME` and `DSH_DESKTOP_USER_DATA_DIR` can run concurrently; launching without the override still focuses the existing instance; neither test instance reads the live profile/state.

## DSH Coding lane side after the contract lands

The planned `desktop-smoke` verification layer will use:

1. a temporary `DSH_HOME` with a copied desktop profile, its `dsh-superagent` entry pointed at a temporary stateDir, GitHub/Feishu Sources disabled, and the fixed one-Ticket seed DB copied into that stateDir;
2. a temporary Electron userData directory and a unique process identity;
3. the original signed `/Applications/DeepSeek Harness.app` executable, launched with those environment variables;
4. DSH Computer Use, selecting the window by the test process id, then:
   - verify the Superagent panel opens;
   - read AX evidence for the four tabs and the seeded Ticket (`主机验收证据`, `总管审查`, all active gate ids);
   - save a screenshot and AX markers into a result manifest;
5. close the smoke app, relaunch with the same temporary roots, and check the profile/state persisted;
6. terminate only the test process and remove the temporary roots.

The recipe is recorded as `desktop-smoke` in the Coding lane verification plan and remains **planned** until DSH Desktop publishes this isolation contract and the recipe can be run without touching live state.

`scripts/dsh-desktop-smoke.mjs` is the prepared smoke runner: it copies the desktop profile and seed DB into a temporary `DSH_HOME`, disables Sources, launches the real `/Applications/DeepSeek Harness.app` binary, and waits for the plugin state DB to record `runtime:masterId`. Because the installed app has no isolated Electron userData override, it refuses while a live desktop main process is running (`pnpm desktop-smoke -- --preflight-only`). In this session it correctly reports live main pid 11484; a clean macOS test session or the DSH userData contract is still required to execute it. Window clicks are intended to be performed by Computer Use after this runner succeeds; the script itself verifies plugin initialization only.

On 2026-12-23 a read-only Computer Use smoke was also run against the current packaged DSH Desktop app (pid 11484, window 24633): it opened the Superagent sidebar button, observed the four tabs `简报 / 工作 / 来源 / 标准与复盘`, the live repository context, the briefing summary and the `环境包 r10` status, captured a screenshot, then restored the original chat session. Artifacts are `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke-2026-12-23.webp` and `.json`. This validates the packaged window and current live profile, but is not an isolated-profile or restart-persistence run; the automated isolated runner remains pending an exclusive/clean session.

## Current one-off evidence

- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-superagent.webp`
- `~/.dsh/state/superagent-prototype/e2e-artifacts/dsh-desktop-live-smoke.json`

The active automated gate remains `web-ui-smoke`; no desktop gate or fake pass is claimed here.
