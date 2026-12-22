# Lessons from merged work

This repository's Coding lane is exercised by Workers (write), the DSH superagent (review), host Environment Pack gates (verify), and the mechanical merge CLI (merge). This file records failures that had to be fixed again or that were verified too thinly. A lesson counts by distinct date; a recurring lesson should become an Environment Pack rule or a documented standard through the normal candidate → review/replay → operator approval path.

`scripts/nightly-review.mjs` produces the daily evidence digest used for this review. The digest is stage 1: it collects evidence and flags signals; it does not create or approve rules by itself.

## 2026-12-22

### A review can look current while it belongs to an old commit

Seen: 1 day. Evidence: after a force-push, GitHub could show an older approval against a newer head while the review body still named the old head; a rewritten branch invalidated assumptions about commits. The fix keeps the reviewed head in review records and requires the record, GitHub `commit_id`, PR head and merge commit parent to agree before merge.

### A green PR head is not a green merge

Seen: 1 day. Evidence: Issue #18 / PR #19 branched at `63cb953…` while main advanced to `e7e3fb3…`. The fixed gate creates a worktree at the reviewed head, merges current main, and runs `pnpm check` on the merged result; it refuses if main moves during the gate.

### Protected main reports blocked before the mirror approval exists

Seen: 1 day. Evidence: after branch protection was enabled, PR #23 reported `mergeable_state: blocked` because the required approval was missing. `code-merge` now accepts the pre-approval blocked state, posts the owner's mirrored approval and `dsh/superagent-evidence` status, then retries the GitHub merge if approval propagation is delayed.

### A comment-only change under src/ can still be a production-scope change

Seen: 1 day. Evidence: Issue #30 / PR #31 asked for a comment-only `src/` edit and no tests. The review-time test-scope guard refused approval, the superagent recorded `request_changes`, and the Worker correctly reported the policy conflict. The resolved fix moved the clarification to README; the src comment was reverted.

### An external review subprocess is not DSH-visible evidence

Seen: 1 day. Evidence: the first reviewer ran as an ephemeral Codex CLI subprocess; its transcript was not retained and the DSH panel could not show its work. Review is now done by the existing superagent Session with `orchestrator_review` records, rendered in the Ticket dossier, and only mechanical merging remains in scripts.
