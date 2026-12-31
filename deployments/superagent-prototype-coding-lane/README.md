# Coding Lane deployment assets

These files are the committed source of truth for this deployment's live superagent-review lane. They are separate from the
generic `teamDefaults` prompts so other deployments keep their existing policy until they opt in.

- `prompt-config.json`: prompt configuration for live revision 10. It overrides `runtime/shared`, `runtime/orchestrator`,
  `runtime/worker`, `runtime/dispatch`, `runtime/work` and the team `delivery` text. The superagent reviews with
  `orchestrator_review` and merges with `orchestrator_merge_pr`; the Worker reports ready and never merges.
- `environment-pack.json`: the active Coding Environment Pack r10 gates (`repo-check`, `red-check`, `break-check`, `web-ui-smoke`), engineering rules
  (`red-evidence-first`, `wait-for-superagent-review`, `regression-test-must-catch-change`, `desktop-smoke-release-acceptance`), and replay controls. Gate/rule activation is never done by copying
  this file directly: create a candidate, replay a gate or review a rule, and approve it as operator.
- `verification-plan.json`: the per-application verification policy mapped to phases and changed paths. Active
  layers with a gateId must reference approved Environment Pack gates; the `web-ui-smoke` browser layer is active via
  the plan-selective `web-ui-smoke` gate. Pre-merge PR gates are `repo-check`, `red-check`, `break-check` and
  `web-ui-smoke`; `desktop-smoke` is post-merge release acceptance at the `release`/`nightly` phases, selected only for
  the desktop/Electron integration entry points, never blocks PR review or merge, and runs automatically in the deployed
  runtime (with host-state records verified by `scripts/desktop-release-acceptance.mjs`). `live-github-smoke` remains planned.
- `ui-smoke-seed.sqlite`: the sanitized one-Ticket fixture used by the plan-selective `web-ui-smoke` gate for its
  isolated Ticket-detail, superagent-review and Environment-Pack checks.
- `branch-protection.json`: the intended `main` protection: one approving review mirrored after superagent approval,
  stale-review dismissal, last-push approval, no force pushes/deletions, and the required commit status
  `dsh/superagent-evidence` posted by `code-merge` after the merged-result gate passes.
- `../../scripts/gh-merge.mjs` and `../../scripts/code-merge.mjs`: the mechanical merge CLI. `gh-merge` is not a reviewer.
- `../../scripts/install-coding-lane.mjs`: saves the prompt config as a new immutable prompt revision when needed and
  installs `~/.local/bin/gh-merge`. It verifies the active Environment Pack against the manifest and fails otherwise.
  Run `node scripts/install-coding-lane.mjs --check` first, then `node scripts/install-coding-lane.mjs`. With
  `--check-remote --repo owner/name` it also compares live GitHub `main` protection with `branch-protection.json`.

The negative-control replay snapshot lives under `~/.dsh/state/superagent-prototype/pack-replay-negative`, intentionally
outside the repository. A fresh installation should create an equivalent deliberately failing snapshot and run the replay
instead of copying the old path.
