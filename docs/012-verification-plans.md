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
| `break-check` | active | ready, merge | changed `src/` files | Environment Pack gate |
| `web-ui-smoke` | planned | ready, release | `src/client/**` or `src/app/http.ts` | ego-browser recipe against isolated DSH Web |
| `desktop-smoke` | planned | release, nightly | package, Cordis patch, runtime/session changes | packaged DeepSeek Harness app recipe |
| `live-github-smoke` | planned | nightly | optional | dedicated test-repository flow |

Active host-command layers still execute through the approved Environment Pack, not through a second duplicate command list. Planned E2E layers are explicit policy only until their isolated runners and evidence recorders are implemented.

## Boundary with the Environment Pack

- **Environment Pack**: immutable gate/rule revisions, candidate replay, operator approval and rollback; the source of truth for commands that are enforced today.
- **Verification Plan**: per-application mapping from change risk to required evidence layers and phases. It may reference approved gates and name future E2E recipes.
- **Host acceptance**: stores command results tied to a ticket and head. E2E recipes will need the same head binding, runner identity, artifacts and fail-closed reporting before they can become blocking gates.

The generic superagent core should not embed GitHub, Electron or browser checks. A future novel or other business Pack can supply its own plan with continuity, style, version-snapshot or human-review layers.

## Current status

The schema and Coding lane manifest are implemented and unit tested. Browser, desktop and live-flow recipes are declared as `planned`; no planned layer is silently treated as passed. The first E2E implementation target is an isolated DSH Web UI smoke runner.
