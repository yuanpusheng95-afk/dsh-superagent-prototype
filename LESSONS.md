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

## 2026-12-25

### PR #42 合并顺利：所有门禁均已验证，并获 superagent 批准

Seen: 1 day. Evidence: Nightly digest 窗口 2026-12-23T19:17:00Z → 2026-12-24T19:17:00Z：合并 PR #42，head 99d12ae6da15，host gates verified: repo-check, red-check, break-check, web-ui-smoke；superagent review: approve；rework and thin-evidence signals: none。对应案例 000840aca7ad4160fa48d01d20e6206c（Verified: Show all waiting Tickets in Briefing）。

PR #42（Show all waiting Tickets in the Briefing）在 head 99d12ae6da15 上完成了 repo-check、red-check、break-check 和 web-ui-smoke 的全部门禁验证，并获得 superagent approve，窗口内没有返工（rework）、门禁或后续跟进信号。现有打包的活跃规则和门禁足以促成一次干净的合并，因此本期 nightly digest 证据不支持新增规则、门禁或测试候选。

## 2026-12-30

### CUA acceptance failures exposed tester infrastructure gaps

Seen: 1 day. Evidence: Nightly digest rework signals for 2026-12-28→2026-12-29; PR #76 head bf3245a3d5c5; gate_verified cases c594ed00addb5e6f6c69ef50d21277fc, ad9a658c920b4e5a86ed7219731bd671, dc4cac2ec06dae057c340637a68e48c8, a8a1822e5b5dd885a98eb750fa8c38c1, a16ce8e28041aff3939da555f65915ea.

PR #76 required three request_changes rounds before approval. The first two were defects in the independent acceptance tooling rather than regressions in the PR: a 300s tester timeout that needed a 600s desktop budget, and an `EPERM` when `cua_run_code` wrote evidence directly under `~/.dsh/state` (fixed by staging under `/tmp` and exporting validated artifacts from the trusted runtime). The third was a genuinely environmental `SESSION_LOCKED` because the macOS session was locked. Fix deterministic acceptance-tooling defects in product code, but treat locked desktops or unavailable windows as missing environment evidence and rerun after recovery instead of editing product code to satisfy them. No new rule, gate, or test candidate was justified by this window.

### All six merges had complete host-gate and review evidence

Seen: 1 day. Evidence: Nightly digest merged-work table and follow-up note; cases fe6939027090d26a99b024cd67cdf4bb, e4dff514e4e46959750fbacb5ebae8dd, ed6e8b574dbc26304ead52859bf8939d, d49bf0d19ff7fcf85bf1a99a9b4d19a5, 0ccf0fe65bd9b6299ba1232d03434c49, c594ed00addb5e6f6c69ef50d21277fc.

PRs #58, #67, #69, #71, #74, and #76 each had repo-check, red-check, break-check, and web-ui-smoke verified and superagent approval. PR #58 and PR #67 both touched src/app/runtime.ts and src/app/worker-workspace.ts but showed no rework signal. The window provides no code-failure evidence for new rules, gates, or tests.

## 2026-12-31

### Live provider probes exposed adapter defects hidden by mocks

Seen: 1 day. Evidence: PR #86 acceptance tester: 'the Gitee comment poller does not request newest-first ordering and breaks on real >1000-comment threads'; '/issues/{number}/comments ignores sort=updated&direction=desc and only honors order=desc'; 'Gitee Issue comment triggers still fail to match their own ThreadContex...'. Cases b8ded37808911583a85e9b68f4e423c0, 795d0167e9014b863137ebba81db60ca, f9eb2fdb445c5124d6628889cf640fd3, f3d3c255b409985202cfdbb778967c51.

PR #86 needed three request_changes rounds. Typecheck, build, focused tests, real-browser, and desktop checks passed, but live Gitee API probes found the comment poller did not request newest-first ordering and used an unsupported query parameter on /issues/{number}/comments, which only honors order=desc. Long comment threads (>~1000) could therefore exhaust the 10-page limit and stall polling. A third round found Gitee Issue comment triggers still did not match their own ThreadContext; the digest truncates the exact mismatch, so its cause is not fully established. Root cause of the polling defects: mock behavior diverged from real provider semantics.

### PR #82 acceptance retries were a tester timeout, not a product regression

Seen: 1 day. Evidence: Acceptance tester at e8c17d6816e2 and 0342f1272099: 'tester Session did not finish within 300s'; digest: 'real-browser UI acceptance passed and desktop Computer Use was not selected'. Cases f82f95be3d409225f9d4e4ab7fd6c8ad, 35401362ecc168936952f98ee4823715, a55b4e717be3644d843c2b2e2cb9a7ce.

PR #82 had two request_changes rounds because the independent acceptance tester Session did not finish within 300s on two heads. Real-browser UI acceptance passed and desktop Computer Use was not selected, so the digest cites no product code/test failure. This is a deterministic acceptance-tooling timeout budget defect, not a locked macOS session or missing app window; it should be fixed in tester tooling rather than by changing product behavior. The same 300s budget was previously noted for PR #76 in LESSONS.md.

### PR #80 needed a gate-coverage rerun and a rejected ready claim

Seen: 1 day. Evidence: Digest: 'Acceptance gate "Repository check: install, tests, typecheck, build" exited with 1. Fix the failure and report ready aga...' and 'the verified host acceptance on this head does not cover all gates in the now-ac...'. Cases cf24f3a23a1bbcda10384e05f07726ec, 55a0e6d7e49ea05a81cd914d8c50845d, 48a0cc8a8c8ae1c423b9027cda46c572.

PR #80 was approved after one request_changes round. The digest records one rejected ready claim because the Repository check gate 'exited with 1', and the mechanical merge refused because verified host acceptance on that head did not cover all gates in the now-active set. The failure's underlying test/typecheck cause is not stated. The final head passed all four gates. This matches the active worker local-preflight rule; no new rule is justified.

### All six merged PRs had complete gate and superagent review evidence

Seen: 1 day. Evidence: Merged work table: #77 0d4a89ca195b, #78 16230b0dbdb0, #80 430cd6523049, #82 1139d1807e09, #86 8505a5171e05, #90 844c7ecf8ccc; all show 'verified: repo-check, red-check, break-check, web-ui-smoke' and 'approve'. Cases 8a8f749d23177bcead8cec7e01f0f757, c5b75c1a3fd910cce18b1f0996a9e417, 6666da5bc36ec7c3e2681c108d99bc15.

PRs #77, #78, #80, #82, #86, and #90 each merged with repo-check, red-check, break-check, and web-ui-smoke verified by the host and superagent approval. #77, #78, and #90 needed no request_changes; #80, #82, and #86 needed 1, 2, and 3 rounds respectively. The active gates and review flow caught the adapter defects before merge.
