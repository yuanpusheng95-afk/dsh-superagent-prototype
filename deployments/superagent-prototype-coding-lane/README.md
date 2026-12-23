# Coding Lane deployment assets

These files are the committed source of truth for this deployment's live superagent-review lane. They are separate from the
generic `teamDefaults` prompts so other deployments keep their existing policy until they opt in.

- `prompt-config.json`: prompt configuration for live revision 10. It overrides `runtime/shared`, `runtime/orchestrator`,
  `runtime/worker`, `runtime/dispatch`, `runtime/work` and the team `delivery` text. The superagent reviews with
  `orchestrator_review` and merges with `orchestrator_merge_pr`; the Worker reports ready and never merges.
- `environment-pack.json`: the active Coding Environment Pack r9 gates (`repo-check`, `red-check`, `break-check`), engineering rules
  (`red-evidence-first`, `wait-for-superagent-review`, `regression-test-must-catch-change`), and replay controls. Gate/rule activation is never done by copying
  this file directly: create a candidate, replay a gate or review a rule, and approve it as operator.
- `verification-plan.json`: the per-application verification policy mapped to phases and changed paths. Active
  host-command layers must reference the approved Environment Pack gates; planned E2E layers are visible policy only
  and never count as passed until their isolated runners record evidence.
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
