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

## 2026-12-24

### 就绪声明必须对应最终版本的验证结果

Seen: 1 day. Evidence: PR #37 对同一变更连续提交 6 次 ready 声明，均因仓库检查或 Web UI smoke 以退出码 1 失败而被拒绝，修复后才通过验证。Worker 在声明 ready 前应针对最终 HEAD 实际跑绿 Verification Plan 选中的全部门禁，失败时先修复并重跑，不能用旧 head 或旧结果替代。

### 完整的验证范围才能形成可合并状态

Seen: 1 day. Evidence: PR #37 最终同时通过 repo-check、red-check、break-check 和 web-ui-smoke，并获得 superagent approve；说明实现、回归证据与 UI 门禁都通过后，才适合进入合并审查。
