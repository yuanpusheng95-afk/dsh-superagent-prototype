# 012 Verification plans

The Coding Environment Pack decides which host commands must pass. A **verification plan** describes the wider, per-application testing policy: which layers of evidence apply to which phase and which changed files. The two are deliberately separate.

An Environment Pack gate is an executable command with an operator-approved revision. A verification layer names the kind of evidence a change needs: a host command, a browser E2E recipe, a packaged-app smoke recipe, or manual evidence. The plan can contain both active and planned layers, so a business Pack can declare its intended test strategy before every runner exists.

## Model

`src/verification/plan.ts` defines the version-1 schema. Each layer has:

- a stable `id`, human `name`, and `kind`: `host-command`, `browser-e2e`, `desktop-e2e` or `manual-evidence`;
- `phases` such as `ready`, `merge`, `release` or `nightly`;
- optional `anyChangedPaths` globs, plus optional `alsoAnyChangedPaths` when two path conditions must both be met (for example a changed test and changed `src/` code for break-check); without them the layer applies to every change in those phases;
- for an active host command, a `gateId` pointing into the approved Environment Pack (or a direct command);
- for a browser/desktop/manual recipe, a `recipe` identifier;
- `required`, `status` (`active` or `planned`), expected evidence names and an optional timeout.

`selectVerificationLayers(plan, { phase, changedPaths })` filters by phase and path. Planned layers remain in the result with `status: "planned"`; `plannedRequiredLayers()` lets a future runner report that required evidence is declared but not yet enforced. This module is policy and selection only: it does not itself run tests or post evidence.

The schema supports `*`, `**` and `?` globs. The current Coding lane asset is `deployments/superagent-prototype-coding-lane/verification-plan.json`.

## Current Coding lane plan

| Layer | Status | Phase | Trigger | Runner |
| --- | --- | --- | --- | --- |
| `repo-check` | active | ready, merge | always | Environment Pack gate |
| `red-check` | active | ready, merge | changed test files | Environment Pack gate |
| `break-check` | active | ready, merge | changed `src/` or `packages/*/src/` files | Environment Pack gate |
| `web-ui-smoke` | active gate | ready, release | `packages/dsh-superagent-client/src/**` or `src/app/http.ts` | `ui-smoke-gate.mjs` → ego-browser recipe against isolated DSH Web |
| `desktop-smoke` | active | release, nightly | desktop/Electron integration entry points: client `package.json`, `src/index.tsx`, `src/app.tsx` | post-merge release acceptance on the deployed `main` app via Computer Use (no second instance); never a PR gate |
| `live-github-smoke` | planned | nightly | optional | dedicated test-repository flow |

Active host-command layers execute through the approved Environment Pack, not through a second duplicate command list. `web-ui-smoke` is backed by the Environment Pack gate `web-ui-smoke`, whose `ui-smoke-gate.mjs` bridge consults this plan and skips unless the layer is selected. `desktop-smoke` is not selected at `ready` or `merge`: it is post-merge release acceptance selected only at `release`/`nightly` for changes to the desktop/Electron integration entry points listed above. Pre-merge PR evidence is host acceptance (`repo-check` including typecheck, unit/integration tests and build, `red-check`, `break-check`), the isolated `web-ui-smoke` browser result when selected, and the independent tester's isolated Web evidence. The packaged desktop app cannot load an arbitrary PR head, so desktop Computer Use is never a pre-merge blocker and the deployment is never switched to a PR branch for it. After merging and deploying `main`, the deployed runtime automatically evaluates the same plan at the `release` phase for the deployed main commit, records the result in host state, runs Computer Use release acceptance when selected, and retries the check on nightly runs; a failure requires fixing or rolling back the deployed release. `scripts/desktop-release-acceptance.mjs` is a read-only operator verification of that host-recorded result and main ancestry. The Coding Environment Pack rule `desktop-smoke-release-acceptance` records the same constraint for Worker prompts. Planned recipes such as `live-github-smoke` remain explicit policy only until their runners exist.

`scripts/install-coding-lane.mjs --check` validates that the plan has unique layer ids, every active layer with a `gateId` references an Environment Pack gate in the deployment manifest, every manifest gate is mapped to an active layer, and non-command layers name a recipe.

## Boundary with the Environment Pack

- **Environment Pack**: immutable gate/rule revisions, candidate replay, operator approval and rollback; the source of truth for commands that are enforced today.
- **Verification Plan**: per-application mapping from change risk to required evidence layers and phases. It may reference approved gates and name future E2E recipes.
- **Host acceptance**: stores command results tied to a ticket and head. E2E recipes will need the same head binding, runner identity, artifacts and fail-closed reporting before they can become blocking gates.

The generic superagent core should not embed GitHub, Electron or browser checks. A future novel or other business Pack can supply its own plan with continuity, style, version-snapshot or human-review layers.

## DSH Web UI smoke harness

`scripts/dsh-web-smoke.mjs` (`pnpm test:e2e:web`) is the first browser E2E runner. It:

- copies the local DSH `web` profile into a temporary `DSH_HOME` and adds this checkout's `dsh-superagent` bundle;
- gives the plugin a temporary empty `stateDir`, disables GitHub/Feishu Sources, and starts an isolated DSH Web process on a random loopback port;
- reads that process's tokenized login URL without printing it;
- drives the real built UI with `ego-browser`, opens the Superagent panel, checks the visible labels `简报`, `工作`, `来源`, `标准与复盘`, clicks every tab and checks its expected empty-state DOM markers, and saves a full-page screenshot for each tab under `~/.dsh/state/superagent-prototype/e2e-artifacts/`;
- writes `dsh-web-smoke-result.json` with tab expectations, observed markers, pass/fail, title, runner, start/finish time, commit and screenshot list (the tokenized login URL is never written);
- terminates the test server and removes the temporary DSH_HOME.

The harness does not touch the live DSH state, live profile cookies, owner GitHub token, or any external service. If the isolated server, browser script, any expected label or any tab marker fails, it exits non-zero. It enables CDP Runtime/Log/Network diagnostics before navigation and fails on console errors, uncaught page exceptions, HTTP 4xx/5xx responses and non-cancelled loading failures; the result manifest keeps those four diagnostic arrays. `scripts/ui-smoke-gate.mjs` bridges it into the host Environment Pack: when the Verification Plan selects `web-ui-smoke` for the changed paths, the gate installs/builds the checkout, runs this harness with the gate's base/head, and fails the acceptance if any check fails. When the plan does not select it, the gate exits successfully with an explicit skip message. Internal UI E2E artifacts stay in the gate's temporary directory and are summarized in the gate output; the default harness run still stores artifacts under `~/.dsh/state/superagent-prototype/e2e-artifacts/`.

The gate loads the fixed, sanitized fixture `deployments/superagent-prototype-coding-lane/ui-smoke-seed.sqlite` by default. It contains one merged Ticket (recent-releases label), its issue/PR threads and messages, one approved superagent review and one verified four-gate acceptance, plus the r10 pack/settings; unrelated rows were removed. A UI change is therefore required to pass the same seeded Ticket-detail/review/gate checks that the manual harness runs. `DSH_WEB_SMOKE_SEED_DB` can override the fixture path for a controlled experiment; a missing fixture fails the selected gate instead of falling back to a less complete smoke.

For a seeded Coding-lane run, pass a prepared state DB with `--seed-db <path>` (the harness copies it into the temporary stateDir). The harness reads the active Environment Pack and picks a merged Ticket that has an approved superagent review and verified acceptance covering every active gate; it then opens that Ticket row and checks the detail snapshot for `主机验收证据`, `总管审查` and all active gate ids, in addition to the four main tabs. The seed file is never modified. A suitable snapshot can be prepared by copying a state DB only when no ticket is active; the harness itself never resumes or mutates the source state.

Evidence binding options:

- `--expected-head <sha>` refuses to run unless the checkout HEAD matches; a dirty worktree is also refused when binding, so evidence describes a committed revision.
- `--base <sha>` derives `changedPaths` from `git diff --name-only <base>...HEAD`; otherwise `--changed-paths a,b` may name them directly.
- `--phase ready|merge|release|nightly` and `--plan <path>` select layers through `selectVerificationLayers` using the same schema as the rest of the plan tooling.

The result manifest records `head`, `expectedHead`, `worktreeDirty`, and a `verificationPlan` object with the profile, phase, changed paths and selected layer ids/kinds/statuses. This is an evidence record; it is still not a replacement for environment-pack acceptance.

## Current status

The schema, Coding lane manifest, isolated DSH Web UI smoke harness, the plan-selective `web-ui-smoke` Environment Pack gate, the independent tester's isolated Web evidence, and the post-merge desktop release acceptance validator are implemented. The browser gate is active in the Environment Pack: Host acceptance runs it only when the Verification Plan selects the layer from the change set, and skips it otherwise with an explicit gate message; the harness can also be run directly with `pnpm test:e2e:web`. The independent Tester runs only pre-merge checks: it never invokes Computer Use and review/merge never requires desktop evidence. `desktop-smoke` remains active for the `release`/`nightly` phases; the deployed runtime checks the deployed `main` change set at release phase, runs an automatic Computer Use Session when selected, verifies the real `cua_run_code` calls, valid raster screenshot and AX markers, and persists the result in host state. `scripts/desktop-release-acceptance.mjs` only verifies that recorded result and main ancestry. The independent Tester Session has a 600-second default wall-clock budget (overridable per run) for pre-merge acceptance, so a full diff, source and test audit can finish and record a verdict. The running host reads that budget from its built bundle, so after changing it rebuild the checkout and restart DSH (or re-enable the bundle) before the next acceptance run. The live-GitHub recipe remains `planned`; no planned layer is silently treated as passed.

A gate command that does not apply to a change set ends its stdout with a structured marker such as `DSH_GATE_RESULT {"status":"skipped","reason":"web-ui-smoke is not selected for this change set"}`. Host acceptance records that gate as `skipped` with `skipReason` instead of `passed` or `failed`: it does not reject the ready claim, and review/merge accepts it as coverage for the current Environment Pack gate while the Ticket view and effectiveness metrics display it separately from passed and failed gates. An explicit marker on a non-zero exit remains a failure.

## Reading skipped gates in the Briefing and Ticket dossier

A gate that exits 0 after reporting `DSH_GATE_RESULT {"status":"skipped","reason":"..."}` is recorded as `skipped`, not `passed` or `failed`, with its skip reason stored as `skipReason`.

- **Briefing**: The decision brief's **Verified** fact shows the passed gate count and appends a separate skipped count when the latest host acceptance is verified with skipped gates. In **Effectiveness**, the **Gates** metric lists passed, failed and skipped counts separately.
- **Ticket dossier**: Under **Host acceptance evidence**, a skipped gate shows the status `skipped` with a dash (`–`) instead of a pass or fail mark, and its skip reason appears in the gate's output area.

Review and merge still require a verified host acceptance for the exact head. A skipped gate counts only for the applicable Environment Pack gate that produced it (matching gate id and command), not for any other gate; a marker on a non-zero exit remains a failure.
