# 011 Auto-review and auto-merge pilot

This document builds on [003 Execution](003-execution.md) and [009 Coding Environment Pack](009-coding-environment.md). It describes the first steps toward the Magpie-style closed loop: **write → independent review → evidence gates → merge**.

## Two lanes

- **Copy-fix lane:** an exact owner-authored `Copy fix:` Issue + one-line Markdown substitution is checked deterministically and merged by the copy-scope reviewer. This remains the narrow, zero-ambiguity path.
- **Code lane:** other PRs go through an independent Reviewer Agent, a formal `APPROVED` review at the reviewed head SHA, and a fresh full repository gate (`pnpm install --frozen-lockfile --prefer-offline && pnpm check`) on a clean snapshot of that head. After the host has recorded verified acceptance for that head, the merge CLI merges with the reviewed SHA pinned only if the approval and gate both hold.

The general lane is implemented by [gh-merge.mjs](../scripts/gh-merge.mjs), which first checks that the host recorded verified acceptance for the PR head and all active gates (see [Host-enforced repository gate](#host-enforced-repository-gate)), then tries the copy lane and otherwise runs [reviewer-agent.mjs](../scripts/reviewer-agent.mjs) and [code-merge.mjs](../scripts/code-merge.mjs). The Reviewer Agent is a separate ephemeral Codex session with read-only tools; it reads the linked Issue, PR description, diff and repository snapshot and must end with `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES`. A missing or ambiguous verdict fails closed. Its verdict is posted from the repository-owner GitHub identity, never the Worker account; both the API `commit_id` and the review body's quoted reviewed head must match the current head (GitHub can present an older review against a force-pushed head, so both are checked). If approved, the merge CLI reruns the full gate on a clean archive of the exact reviewed snapshot before merging; a failed gate posts `REQUEST_CHANGES` with the output tail and does not merge. Immediately before merging it re-reads the PR and reviews to refuse if the head moved, mergeability changed, or a later review blocked it. After merging it requires the merged PR to name the same reviewed head and the merge commit to include that head as a parent; otherwise it fails closed rather than reporting success. Snapshots are taken locally with `git archive` from the Worker's checked-out head and API requests retry transient failures.

## Host-enforced repository gate

In addition to the merge CLI's code-lane gate, the host enforces the live Environment Pack on every ready claim. Live Environment Pack r4 contains the `repo-check` gate, which sets `CI=true` for non-interactive pnpm, runs `pnpm install --frozen-lockfile --prefer-offline` then `pnpm check` (typecheck, tests, build), with a 600 second timeout. Replay evidence: current `main` passed the gate, a deliberately failing negative-control snapshot failed it, replay matched 2/2 expected outcomes, and the operator approved revision 4.

Before `gh-merge` can merge, the Worker must report ready and the host Environment Pack must record verified acceptance for that PR head and all active gates; `gh-merge` reads this evidence and refuses otherwise. If the host rejects, the Worker fixes and reports ready again; if the Reviewer or gate rejects, the Worker resubmits for a new head and host verification.

## Scope

The pilot only accepts an Issue authored by the repository owner, with a `Copy fix:` title and the exact body template:

```text
Change:
> old sentence

to:
> new sentence

Scope: this wording change only; preserve all meaning and change nothing else.
```

The only text change allowed is a single literal occurrence of `old sentence` replaced by `new sentence` in one `README.md` or `docs/*.md` file. No executable code, workflow, configuration, or additional file is allowed. The PR must be authored by the agent account (`yuanps` by default), cite exactly one source Issue, target `main`, and modify one Markdown file with one addition and one deletion.

## Independent reviewer and merge identity

[scripts/copy-review-merge.mjs](../scripts/copy-review-merge.mjs) is a deterministic reviewer. It never checks out or runs pull-request code; it reads the Issue, PR metadata, reviews, and file contents through the GitHub API.

It verifies:

- the source Issue is open, owned by the repository owner, and matches the exact copy-fix template;
- the PR has one changed Markdown file, authored by the configured agent account;
- the PR's base-to-head file change is exactly the one requested literal substitution, with no other character changed;
- the same literal substitution still applies cleanly to the current `main` file and the PR is cleanly mergeable;
- no reviewer has requested changes.

When `--apply` is given, the reviewer submits an `APPROVE` review, merges with the reviewed head SHA pinned, verifies that resulting `main` content equals the expected copy-only result, comments on the source Issue, and closes it. The reviewer uses the repository owner's GitHub identity, which is separate from the agent account used by the Worker. The script is dry-run by default.

```sh
node scripts/copy-review-merge.mjs 3 5 --repo owner/name --author yuanps
node scripts/copy-review-merge.mjs 3 5 --repo owner/name --author yuanps --apply
```

The reviewer expects a token for the reviewer account in `~/.config/gh` (or `--config-dir` / `COPY_REVIEWER_GH_CONFIG`). It obtains the token through `gh auth token --user <reviewer>` and never prints it.

### Merge CLI for Workers

[scripts/gh-merge.mjs](../scripts/gh-merge.mjs) is the Worker-facing CLI. It implements the `pr merge` call shape used by the Delivery requirements paragraph:

```sh
gh-merge pr merge <number> --auto --merge --match-head-commit <sha> --repo owner/name
```

It requires `--match-head-commit`, reads the host acceptance evidence for that PR head and all active gates and refuses unless it is verified, passes that SHA to the reviewer as `--head`, and returns non-zero unless the PR was actually verified and merged. `--disable-auto` is a no-op because this lane never leaves a pending auto-merge request: the reviewer either merges the reviewed head atomically or does nothing. Install a small wrapper with absolute paths, so it still works from a Worker shell with a minimal `PATH`:

```sh
chmod +x scripts/gh-merge.mjs scripts/copy-review-merge.mjs
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$(command -v node)" "$PWD/scripts/gh-merge.mjs" > "$HOME/.local/bin/gh-merge"
chmod +x "$HOME/.local/bin/gh-merge"
```

The deployment's editable Delivery requirements then needs to name `gh-merge` and describe this lane. The live profile prompt is configuration, not repository default text: keep the default generic so other deployments without the wrapper are unaffected. In the local desktop profile the text appended to the delivery section is:

```text
Evidence-gated merge lane (this paragraph overrides the generic report/auto-merge order for this merge CLI): When `/Users/zzsy/.local/bin/gh-merge` exists and is executable, it is this section's merge CLI for PRs opened from this deployment. First finish the PR and call `orchestrator_report` with state `ready` so the host Environment Pack gates run on the committed head. Do not run `gh-merge` before a report returns `reported:true` for the current head; `gh-merge` reads host evidence and refuses without a verified host acceptance covering the active pack gates. If the report returns `reported:false` (for example a failed gate or dirty worktree), fix the cause, commit and push if needed, then report ready again. Once `orchestrator_report` returns `reported:true`, run `/Users/zzsy/.local/bin/gh-merge pr merge <number> --auto --merge --match-head-commit <sha> --repo $DSH_SUPERAGENT_GITHUB_REPOSITORY`. For an exact owner-authored Copy fix Issue matching the Change/to/Scope template, the command runs a deterministic copy-scope review. For any other PR, the command invokes an independent Reviewer Agent and records its APPROVE or REQUEST_CHANGES verdict on the reviewed head; that APPROVE is the independent review this lane requires, so do not wait for a separate human approval before running `gh-merge` in this lane. The command then reruns the full repository gate (install and check) on a fresh snapshot of the reviewed head and merges with that head pinned only if both the approval and gate pass. If it reports REQUEST_CHANGES or a gate failure, fix the findings, commit and push the new revision, call `orchestrator_report` ready again so the host verifies the new head, and run `gh-merge` again for that head. Before pushing another revision, run `/Users/zzsy/.local/bin/gh-merge pr merge <number> --disable-auto --repo $DSH_SUPERAGENT_GITHUB_REPOSITORY`. Do not use it for a PR whose author is not the deployment's agent account. When `/Users/zzsy/.local/bin/gh-merge` is not available, this section names no merge CLI and a person merges every PR.
```

## What this pilot does not yet do

- The copy lane is deterministic only; general code changes use the independent Reviewer Agent above.
- The host now enforces repository checks on ready claims through the active Environment Pack's `repo-check` gate, and `gh-merge` requires the host's verified acceptance for the PR head before it will merge. The merge CLI's code-lane gate still reruns the checks on the reviewed snapshot; broader per-business/pack gates and nightly rule promotion remain future work.
- The Reviewer Agent uses the local Codex CLI/model and is read-only; it does not run mutating checks itself.
- There is no polling daemon or GitHub Actions trigger: a Worker calls `gh-merge` when it opens a PR. The repository token available to this pilot lacks the `workflow` scope, so a GitHub Actions workflow cannot be pushed from it.
- It does not yet include release automation or Magpie's nightly retrospective loop. Environment Pack cases and replay already give the review loop a place to record evidence; a scheduled reviewer remains future work.

## Validation

The parser and exact-substitution verifier are covered by `tests/copy-review-merge.spec.ts`; the Reviewer verdict parser and review brief are covered by `tests/reviewer-agent.spec.ts`; the approval guard is covered by `tests/code-merge.spec.ts`; the merge-side host-acceptance evidence guard is covered by `tests/host-gate.spec.ts`. The reviewer first merged copy-fix PRs #3 and #5 and closed their source Issues. It was then exercised end to end through the Worker path: owner-authored Issue #6 was accepted as a Ticket, the Worker opened PR #7, invoked `gh-merge` against reviewed head `300ca5b83c`; the owner identity approved that head, merged it as `eec8645da1`, and closed Issue #6.

The general coding lane was exercised through Issue #8 → PR #9. The Worker exported `reviewerDecision`, added four regression tests, and opened PR #9. The independent Reviewer Agent reviewed head `4dc616b74e`, posted an `APPROVED` review naming that head; `code-merge` verified the approval, ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on a fresh snapshot in 51s, recorded the gate evidence, and merged PR #9 as `55b356bf8b`. Issue #8 closed and the Ticket ended with outcome `merged`. That run also exposed the stale-approval after force-push issue and transient GitHub API fetch failures; both are covered by the review-head marker and retry logic in the scripts.
