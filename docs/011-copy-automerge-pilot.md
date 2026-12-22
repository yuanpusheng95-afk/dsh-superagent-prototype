# 011 Copy-fix auto-review pilot

This document builds on [003 Execution](003-execution.md) and [009 Coding Environment Pack](009-coding-environment.md). It describes the first, deliberately narrow step toward the Magpie-style closed loop: **write → independent review → merge → close Issue** for exact copy fixes.

## Scope

The pilot only accepts an Issue authored by the repository owner, with a `Copy fix:` title and the exact body template:

```text
Change:
> old sentence

to:
> new sentence

Scope: this wording change only; preserve all meaning and change nothing else.
```

The only code change allowed is a single literal occurrence of `old sentence` replaced by `new sentence` in one `README.md` or `docs/*.md` file. No executable code, workflow, configuration, or additional file is allowed. The PR must be authored by the agent account (`yuanps` by default), cite exactly one source Issue, target `main`, and modify one Markdown file with one addition and one deletion.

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

## What this pilot does not yet do

- It is an **independent deterministic reviewer**, not an LLM Reviewer Agent. It only handles the exact copy-fix lane above.
- It is not yet called automatically by a Worker. The Worker's default Delivery requirements still name no merge CLI, so a person merges normal PRs. A later step should name a dedicated merge CLI wrapper in the deployment's Delivery requirements (or install an independent reviewer bot) and make it call this script after a copy-lane PR is ready.
- It does not replace the host's auto-merge rules or Environment Pack gates. Before widening the lane, add host-executable gates and proven cases to the active Environment Pack; the live prototype deployment is currently on an empty r2 rollback pack.
- It does not yet include release automation or Magpie's nightly retrospective loop. Environment Pack cases and replay already give the review loop a place to record evidence; a scheduled reviewer and automatic rule promotion remain future work.

## Validation

The parser and exact-substitution verifier are covered by `tests/copy-review-merge.spec.ts`. The pilot was exercised against the two open copy-fix PRs (#3 and #5), which were approved, merged under the repository owner identity, and whose source Issues were closed.
