# 009 Coding Environment Pack

This document builds on [000 Philosophy](000-philosophy.md), [001 Domain model](001-domain.md), [003 Execution](003-execution.md), and [006 Deployment](006-deployment.md). It describes the first implemented slice of business environment engineering for the Coding pack: host-enforced acceptance, evidence, cases, and a governed slow loop for rules and gates.

## Why this layer exists

A Worker reporting `ready` is a claim, not a verified result. A Workflow that only records the claim turns the approval queue into the quality system. The Coding Environment Pack moves repeatable checks out of prompt text and into host-run gates, then records what happened as cases that can justify future changes to the environment.

The layers stay separate:

- **DSH**: models, Agent Sessions, tools, presets, persistence.
- **Super-agent core**: Sources, Triggers, Threads, Eval, Tickets, Mandates, Assignments, Channels.
- **Coding Environment Pack**: engineering constraints, acceptance gates, evidence, cases, and governed environment revisions.

Policy still decides who may request work and what a Ticket is allowed to attempt. The Environment Pack decides what must be true before the host accepts a `ready` claim. A quality rule never widens a Mandate.

## Pack revisions

`EnvironmentPack` starts at immutable revision 0 with no rules and no gates. Approving a candidate publishes a new immutable revision; rolling back publishes another revision that copies an older one. Old revisions remain in history.

A revision contains:

- **rules**: short human-readable engineering constraints injected into new Worker prompts, each with a stable `id`, title, text and enabled flag;
- **gates**: executable checks with a stable `id`, name, shell command and per-gate timeout.

Operator baseline gates configured in **Settings → Execution → Acceptance gates** are always effective. Gates approved into the active pack are added to those baseline gates. A gate id must be unique across both sources.

## Acceptance on `ready`

`orchestrator_report` with `state="ready"` is intercepted by the host before `Engine.report` runs:

1. If no gate is effective, `requireGates=false` records `unverified` and preserves the legacy ready behavior. `requireGates=true` rejects the claim with `gates-required`.
2. Otherwise the Ticket directory must be a git worktree. The host captures `HEAD` and branch, and requires a clean `git status --porcelain` result. Dirty worktrees reject the claim with the dirty paths; the Worker must commit before reporting ready.
3. The host runs every effective gate in order with `sh -c <command>` in the Ticket directory, with the same worker-context environment as the prepare command and a per-gate timeout. It stops at the first non-zero exit, timeout, or command error.
4. If any gate does not pass, the host records a rejected acceptance record and returns it as the tool result with `reported:false`. The Worker continues in the same Session and is told to fix the gate and report ready again. No ready report reaches Eval/Channel and no person is asked to review it.
5. After all pass, the host verifies that `HEAD` did not move, records `verified` evidence, and only then passes the ready report to `Engine.report`. The concise evidence message is appended to the report summary that reaches the main Session and source Channel.

Each acceptance record includes status, reason, ticket and assignment ids, exact commit, branch, optional PR link, timing, and one evidence entry per executed gate: status, exit code, duration, stdout/stderr tails and truncation flags. History is capped at 30 records per Ticket. Evidence is stored in the plugin state database; ticket detail exposes the recorded evidence in the panel.

`verified` means the configured host gates passed at a clean committed revision. It does not prove semantic correctness beyond those gates and is not a security boundary; gates run as the operator's OS user with the Worker environment.

## Cases

Every gate-rejected ready claim and every verified ready claim automatically creates a case:

- `gate_rejected`: the Worker claimed ready but the host rejected it (including dirty-worktree rejections);
- `gate_verified`: every effective gate passed.

Cases created from committed failures and successes contain a snapshot: the Ticket directory and exact commit. Dirty-worktree rejections have no usable commit snapshot.

A person can add `human_rework` or `human_accepted` cases through the Environment settings group or `POST orchestrator/api/environment/cases`. If a Ticket id is given, the case borrows the commit snapshot from that Ticket's latest acceptance evidence. The management API also accepts an explicit `{directory, commit, branch}` snapshot to import an existing local commit, which is how review outcomes and historical fixes can enter the same case library.

## Candidates and replay

A candidate is a proposed rule or gate with a rationale and zero or more linked cases. It has no effect until approved.

1. Create a candidate through **Settings → Environment** or `POST orchestrator/api/environment/candidates`.
2. For a **gate** candidate, run `POST .../candidates/:id/replay`. Replay creates a clean detached temporary git worktree for each linked case commit and runs only the proposed gate there. A `gate_verified` or `human_accepted` case must pass; a `gate_rejected` or `human_rework` case must fail. Unavailable snapshots, missing worktrees, command errors and timeouts fail the replay.
3. A gate candidate becomes `replay_passed` only when every linked case matched its expected outcome. It still needs explicit approval. A failed replay cannot be approved.
4. **rule** candidates cannot be deterministically replayed. Calling replay marks them `manual`; a person reviews the rationale and cases and either approves or rejects them. Approval records the decision maker and does not claim replayed behavior.
5. `approve` publishes a new pack revision containing the proposed rule or gate. Duplicate ids are refused. `reject` records the decision without changing the pack.

Replay is evidence, not a proof of safety: a gate can overfit the linked commits, and a snapshot unavailable on this machine blocks replay rather than being skipped.

## Approval, rollback and observation

Approval, rejection and rollback are management-panel actions (owner-authenticated, same-origin HTTP API). Each decision records the reviewer label and optional note. Rolling back to revision N publishes a new revision that copies N's rules and gates; the active revision number never decreases.

The Environment settings group shows:

- the active revision, rules and gates;
- recorded cases with kind, summary, reason and commit;
- candidates with replay results and approve/reject/replay controls;
- an editor for a new rule or gate candidate;
- revision history with rollback controls.

The main management API is:

| Route | Operation |
| --- | --- |
| `GET environment` | active pack, revision history, cases, candidates |
| `POST environment/cases` | add a human rework or acceptance case |
| `POST environment/candidates` | propose a rule or gate |
| `POST environment/candidates/:id/replay` | replay a gate or mark a rule for manual review |
| `POST environment/candidates/:id/approve` | approve and publish a new revision |
| `POST environment/candidates/:id/reject` | reject without changing the pack |
| `POST environment/rollback` | publish a new revision copying an older one |

## Scope and current limits

This is the executable core of the Coding pack, not automatic self-modifying intelligence.

- Gates are operator-authored checks or tests; the system does not yet generate new test code automatically.
- Rule replay is human judgement. There is no LLM-backed historical replay score, and none is claimed.
- Case capture is automatic for gate outcomes and manual for human reviews. A future Source integration can derive review rework cases from PR review threads and commits directly.
- Gate commands and replay run with operator OS permissions; use only trusted gate commands and repository commits.
- Pack data is stored in the plugin's SQLite key-value store and participates in the same state-directory backup as Tickets. It has not yet been extracted into an independently installable environment-pack package.
- The Content Operations pack is a later migration test; this document only covers the Coding pack.
