# 011 Superagent review and mechanical merge

This document builds on [003 Execution](003-execution.md) and [009 Coding Environment Pack](009-coding-environment.md). It describes the coding lane after the review moved into the existing DSH superagent:

**Issue → Ticket → Worker → PR → host Environment Pack gate → superagent review → mechanical merge → Issue close.**

The Worker writes and self-reviews code. The **superagent main Session** reviews the ready pull request in its own visible DSH session. The host enforces repository checks. `gh-merge` does not review or decide anything; it only executes a merge when the two evidence records for the exact head agree.

## Host-enforced repository gate

The live Coding Environment Pack is **r10**. Its `repo-check` gate sets `CI=true` for non-interactive pnpm and runs:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm check
```

The command covers TypeScript, the full test suite and the build, with a 600 second timeout. The gate runs on the host when a Worker reports `ready`; a rejected claim is not recorded as ready and the Worker must fix and report again.

The second host gate is **`red-check`**. It runs `scripts/red-check.mjs --workdir . --base "$(git merge-base HEAD origin/main)" --head HEAD`: when the PR adds or modifies test files, they are overlaid onto the PR base and run there; the gate requires real failing tests on base (compile/import errors and `Tests no tests` do not count). It has a 600 second timeout and skips cleanly when no test file changed.

The r4 candidate proved the `repo-check` gate with current main passing and a deliberately failing test snapshot failing. The r5 candidate added `red-check` with two more real replay controls: current main with no changed tests passed, and a newly added test that already passes on base was rejected for missing red evidence. Both replays matched 2/2 expected outcomes.

## Superagent review in the real DSH session

When the host verifies a ready PR, the Worker's report reaches the existing superagent main Session as a `worker_report`. The superagent then reviews the change itself, with the same tools and transcript visible under **总管** in the DSH panel:

1. Read `ticket/<ticket_id>` and `ticket/<ticket_id>/result` for the source request, PR number, head and host acceptance evidence.
2. Read `github/pulls/<pr_number>/files` (and further pages when `next_resource` is present; read relevant files as needed) for the actual diff.
3. Call the main-only tool `orchestrator_review` with `ticket_id`, the exact `head`, `verdict` (`approve` or `request_changes`), `summary` and concrete `findings`.

`orchestrator_review` ([src/app/tools/main.ts](../src/app/tools/main.ts)) validates the evidence before recording:

- the ticket is open;
- its latest host acceptance is `verified` and covers every gate in the active Environment Pack;
- the accepted commit, the reviewed `head` and the open PR's current head are identical;
- the PR belongs to the deployment's agent account.
- for `approve`, the changed pull-request files also satisfy the test-scope rule: a production change under `src/` without an added/modified test file is refused before any approval is recorded (the reviewer should record `request_changes` with findings).

The verdict is stored as a `SuperagentReview` record under `review-record:<ticket_id>` ([src/reviews.ts](../src/reviews.ts)). Every record binds the ticket, PR number, exact reviewed head, host acceptance ID, reviewer session, summary and findings. The Ticket dossier renders these records under **总管审查 / Superagent review**, including the reviewed head and a button to open the superagent session.

- `request_changes` records the findings and sends them to the Worker as a note; the Worker fixes, pushes, and reports `ready` again for a new host verification.
- `approve` enables the host tool `orchestrator_merge_pr`. The superagent calls it with the same ticket and head; the host runs the mechanical merge with its own timeout and returns `merged:true/false`, so the main Session's 5 second shell limit cannot block or misreport a merge.
- If `orchestrator_merge_pr` returns `merged:false` with a fixable code/test evidence failure (red-check, test-scope, changed-test or repository check), the superagent records a `request_changes` verdict with the same head and the failure lines as findings so the Worker wakes and fixes them; a transient GitHub/mergeability error is retried once, otherwise reported honestly.

Workers are not a merge CLI caller: they report ready and wait. The live deployment's prompt revision 10 overrides the generic built-in prompt sections to encode this workflow; the generic prompt defaults and other deployments are not silently changed. The versioned deployment assets are committed under `deployments/superagent-prototype-coding-lane/`: the prompt configuration, the active gate manifest, and `scripts/install-coding-lane.mjs`, which saves a prompt revision, verifies the Environment Pack matches the manifest, and installs the repo-managed merge wrapper. Activation of a gate still goes through candidate → real replay → operator approval.

## Mechanical merge and fail-closed checks

[gh-merge.mjs](../scripts/gh-merge.mjs) is a mechanical CLI, not a reviewer. Before it calls [code-merge.mjs](../scripts/code-merge.mjs), it reads the live state through [host-gate.mjs](../scripts/host-gate.mjs) and refuses unless both are true for the exact head:

- a verified host acceptance for this PR head covers every gate and command in the active pack revision;
- the latest superagent review recorded for that ticket and head is `approve`.

It passes the ticket's worker directory to `code-merge`; no reviewer process, Codex CLI or external model runs inside the merge path.

The `--disable-auto` form is retained only for compatibility; this lane never leaves a pending auto-merge request, so it prints a no-op message and exits successfully.

GitHub branch protection on `main` is enforced for administrators, requires one approving review that is not from the last pusher, dismisses stale approvals on new pushes, blocks force pushes and deletions, and requires the commit status context `dsh/superagent-evidence`. `code-merge` posts that status as success on the reviewed head only after host acceptance, superagent approval, and the merged-result repository gate pass.

Before merging, `code-merge` mirrors the recorded DSH superagent approval as a GitHub `APPROVED` review by the repository owner on the exact reviewed head, with the superagent review ID and host acceptance ID in the body. This is a mirror of the DSH decision, not a separate external reviewer. A protected PR initially reports mergeability as `blocked` while the required approval is missing; `code-merge` accepts that pre-approval blocked state, posts the mirror approval, and retries the GitHub merge if approval propagation is momentarily delayed.

`code-merge` then independently:

- checks the PR is open, non-draft, targets `main`, was authored by the agent account and is mergeable (accepting a `blocked` state while the required approval is missing); there is no changed-line cap: all evidence gates must pass regardless of PR size;
- refuses any outstanding human/automated GitHub `CHANGES_REQUESTED` review (latest substantive review per reviewer wins after resubmission);
- refuses PRs that change production source under `src/` (`src/**/*.ts`, `src/**/*.tsx`) without also adding or modifying a test file (`**/*.spec.ts`, `**/*.spec.tsx`, `**/*.test.ts`, `**/*.test.tsx`), using changed paths from `git diff --name-only <pr.base.sha>...<pr.head.sha>` in the ticket workdir and failing closed when they cannot be obtained; docs-only, tests-only and scripts-only changes stay allowed;
- if the PR adds or modifies test files, runs `scripts/red-check.mjs`: it overlays those test files onto the PR base and requires real Vitest test failures there (a compile/import error does not count), then the merged-result gate must pass those tests on the new code;
- if that PR also changes production `src/` code, runs `scripts/break-check.mjs`: it mutates one added production expression at a time (comparison/boolean/arithmetic/bitwise operators, `??`, unary `!`, boolean/string/numeric literals, never module specifiers) and requires the changed tests to fail on at least one mutant (it skips cleanly when no supported mutation/test pair exists);
- creates a temporary worktree at the reviewed head, fetches the latest main, merges main into it, and only then runs `pnpm install --frozen-lockfile --prefer-offline && pnpm check` — a failure or merge conflict in that merged result blocks the merge;
- records the tested main SHA and refuses to merge if main advanced during that gate;
- after confirming the merged commit includes the reviewed head as a parent, creates an idempotent merge-scoped GitHub Release (tag `dsh-<YYYYMMDD>-<merge-sha8>`) whose notes point back to the superagent review, host acceptance, tested main, PR and required status; release failure is logged but does not undo an already-confirmed merge;
- re-reads host acceptance, superagent review, PR head and mergeability immediately before merging; any change fails closed, except that the expected pre-approval `blocked` state is accepted;
- posts the mirrored `APPROVED` review (skipped if the repository owner already approved the exact head with the same superagent review marker);
- merges with the reviewed head pinned in the GitHub merge API (`sha` parameter), retrying briefly if approval propagation delays the merge;
- verifies the merged PR names the same head and that the merge commit has the reviewed head as a parent; response-loss recovery only treats the PR as merged when those checks hold.
- closes the Ticket's original GitHub Issue after the merge when it is still open, so Issue closure does not depend on a PR body keyword.

The old `scripts/copy-review-merge.mjs` deterministic copy utility and its tests remain as a historical utility, but the active evidence-gated lane no longer calls it and the external `reviewer-agent` subprocess has been removed.

## Regression coverage

- [tests/host-gate.spec.ts](../tests/host-gate.spec.ts): host acceptance must match PR, head, active gate ids and commands; the latest superagent review for a head must be `approve`.
- [tests/code-merge.spec.ts](../tests/code-merge.spec.ts): merge commit parent contains the reviewed head; missing superagent approval, moved head, closure, mergeability loss and outstanding change requests all refuse; resubmission uses the latest review per reviewer; production `src/` changes without a changed test file refuse, while src changes with tests and docs-only, tests-only or scripts-only changes stay allowed.
- [tests/reviews.spec.ts](../tests/reviews.spec.ts): review records are bound to ticket, PR, reviewed head and host acceptance; a later approval replaces an earlier request-changes for the same head.
- The live shell refusal was also exercised: running `gh-merge` with a state database missing host acceptance exited 1 without attempting a merge.

## Validation history

The earlier independent-reviewer pilot merged copy-fix PRs #3, #5 and #7 and the code-lane PR #9 through an external reviewer subprocess. Those runs exposed force-push stale-approval and transient GitHub API failures and led to the head-bound review evidence and retries now retained in the mechanical lane.

The host gate first caught a real no-TTY `pnpm` purge during Ticket #10's ready claim; that claim was rejected and not recorded. After `CI=true` and the r4 replay approval, Ticket #13 passed the r4 host gate in 41 seconds and was reviewed and merged through the earlier external-reviewer pilot.

The superagent-native lane was exercised end to end through Issue #14 → Ticket `81c1f346874e2bf95966dae0abf4ef61` → PR #15. The Worker opened PR #15 at head `62b1b4d6c6888602389c8ea366d0a9340fa25317` and reported ready without calling a merge CLI. The host `repo-check` verified that exact head (acceptance `0e5b4222dedc3975907266445dcf06d6`, 38.8 seconds). The existing superagent main Session then read the ticket and PR files, called `orchestrator_review` with verdict `approve`, and recorded review `5a47cecfb6177fcb0551ad9f5bb8238c` bound to that head and host acceptance. It ran the returned mechanical merge command; `gh-merge` verified both records, `code-merge` re-ran the repository gate, and PR #15 merged as `d1d2295dbdf378e8589090ecf91a5933708274d9`. Issue #14 closed and the Ticket ended with outcome `merged`. No Codex reviewer process ran in this path.

The next code PR exercised two more hardenings. Issue #16 → PR #17 bound the superagent approval lookup to the PR number as well as the ticket and head. Superagent review `1d4b59dbf00144a7012b01cd5b9da833` approved head `391c210b1a2da39e600251c840612e68dbefadd0`, and the superagent called `orchestrator_merge_pr` as a host tool (no shell timeout and no bash merge command). PR #17 merged as `63cb953675aa010c2f0e5c13e62367c43f71eae1`. Its PR body omitted the usual closing keyword, which exposed another gap; Issue #16 was closed manually, and `code-merge` now closes the Ticket's source Issue itself.

Issue #18 → PR #19 tested the merged-result gate with main actually moving. The Worker branched at `63cb953…`; main advanced to `e7e3fb3…` before its PR was reviewed. The host gate verified PR head `79e15d2c013cbad4f01cd011b6b59998a4aa99c3` in 35.5 seconds (acceptance `e4a7c059fd11d3bfcc2d551b4f72e43b`), superagent review `43007b1fa8003c501c3ae438546319d4` approved it, and `orchestrator_merge_pr` ran a merged-result gate that merged `main` at `e7e3fb3…` into the reviewed head and passed `pnpm check` in 44 seconds. GitHub merged the PR as `ff8db214c61d2b53c4e6d598d5eee6056f88d5d4`; Issue #18 was closed automatically by the mechanical merge, and Ticket `5e5175b6392c190f05ec6c2559920cdb` ended `merged`.

Issue #20 → PR #21 exercised the red-test gate on real code. The Worker extended `parseTestFailureCount` and added regression tests at head `328e6b23e00fd0a853fdfaeb0d2ab5185f8c5c1c`. Host `repo-check` verified the head in 39.8 seconds (acceptance `78470ba669b53811e58f968702f19975`), superagent review `5a13aeaf683f573a43854993c2e2e78d` approved it, and `code-merge` ran `red-check`: overlaying the changed test file on base `46c254fa99c2b47427e304f69c7540278782aa60` produced **one real test failure** on the old code; the merged-result gate then merged main at `46c254f…` and passed `pnpm check` in 44 seconds. PR #21 merged as `9f755e90a1a444760da64767fd6f05da5cb957bc`, Issue #20 closed, and Ticket `d563908c5d588a8c2ca0dbd3adb6a6d0` ended `merged`.

The host `red-check` gate was then promoted into Environment Pack revision 5 through candidate `9130ec0e4a0e221f7d2a5ad33c954d0f` after replay matched both new controls; it now runs on every ready claim together with `repo-check`.

The `break-check` mutation gate was then promoted into Environment Pack revision 8 through candidate `0055f8ce819b504552c688801164fbe6` after replay matched both controls: current main with no changed production/test pair passed, and a snapshot whose changed tests ignored a mutated production operator was rejected. The host now runs `repo-check`, `red-check` and `break-check` on every ready claim.

Nightly stage-2 produced rule candidate `23fcbde8a9c2481b80e3091b8b8b954b` (`regression-test-must-catch-change`) from the digest and three cited cases. It was reviewed, marked manual-replay, and approved as revision 9: a behavior change must also pass reverse-change evidence after the base-red test (tests must fail when only the logic change is reverted), making the Worker expectation for the host break-check explicit.

The plan-selective `web-ui-smoke` gate was then promoted into revision 10 through candidate `59e8e691c548f44650a16a21eabe9bdc`. Its recorded replay showed a non-UI change skipping and passing and a "broken label" control failing, but the controls later proved insufficient: the negative case failed because the gate passed the literal `HEAD` to an expected-SHA check, not because the browser saw the broken label, and the first positive case only exercised the skip path. A real UI PR then exposed that the host gate env lacked DSH install paths. After fixing HEAD resolution and path discovery, and adding the fixed seeded fixture, fresh worktree controls were run: a harmless UI edit passed the seeded browser smoke (including Ticket detail/review/gates), while breaking the actual `duty.nav.standards` label made it fail. The active r10 gate now runs the seeded smoke by default and fails closed if its fixture is missing.

Issue #36 → PR #37 exercised the r10 UI gate end to end on a real UI wording change. Host acceptance passed `repo-check`, `red-check`, `break-check` and `web-ui-smoke`, the superagent approved head `0e7f4e0f83e830a7d7cd296aed92e3666a6c80f1`, and the PR merged as `96e4d36`. The run also fixed the gate path: `ui-smoke-gate.mjs` resolves `HEAD`/base to full SHAs, the runtime discovers `DSH_INSTALL_DIR` and `DSH_NODE_EXECUTABLE` inside the desktop host and passes them to host gates, `Sessions.install()` reattaches tools to live Sessions after a plugin reload, and Vitest timeouts were raised for slow acceptance runs. The gate now uses the checked-in one-Ticket `ui-smoke-seed.sqlite` fixture by default, so the next UI PR's host acceptance checks the seeded Ticket detail, superagent review and active gates.

Issue #39 → PR #40 then exercised the seeded gate on a non-client UI-validation path: `src/app/http.ts` gained `Referrer-Policy: no-referrer` on management JSON responses with an HTTP test. Host acceptance passed `repo-check`, `red-check`, `break-check` and `web-ui-smoke` (18.6s) on head `766f41d2…`; the gate loaded the checked-in seeded fixture and all console/page/network diagnostic arrays were empty. The superagent approved and PR #40 merged as `dca34cf`.

Two evidence-backed engineering rules were then approved through the rule-candidate lifecycle into revisions 6 and 7: `red-evidence-first` (base-red regression evidence for production source changes) and `wait-for-superagent-review` (Workers report ready and wait; never self-merge or bypass the host gate). They are rendered into Worker prompts by `EnvironmentPack.rulePrompt()` and recorded in the repo-managed `environment-pack.json` manifest.

Issue #30 → PR #31 exercised real reviewer rejection and resubmission. The Worker opened head `81386f4ba8e61f060755fd886aabf3e8c81ce65e` as a comment-only `src/` change with no test change, as the request explicitly asked. Host r7 passed `repo-check` and skipped `red-check`; the superagent's approval attempt was then refused by the review-time test-scope guard, so it recorded `request_changes` (review `163cdd9a…`, findings naming the missing test evidence) and woke the Worker with the note. The Worker reported blocked with a concrete policy question; the owner answered to relocate the wording to `README.md` and revert the src edit. The Worker pushed new head `7601f26cd20ed061002cdc2dd0170e01e2656a3a` (README-only), the host gates verified it, the superagent recorded approve `33b105a0…`, and the mechanical merge merged PR #31 as `57024eb…`, closing Issue #30.

Issue #34 → PR #35 exercised the Worker sandbox change. `Sessions.ensure()` now sets Worker sessions to the DSH `workspace-write` preset and grants only the linked worktree's shared Git directory through `ctx.sandboxPolicy.registerWritableRoot`; the superagent host keeps `danger-full-access`. The Worker completed a docs-only change, ran `pnpm check`, committed, pushed and reported ready under the sandbox; all three host gates passed and the PR merged as `feacd53…`.

## Nightly review (stage 1)

`scripts/nightly-review.mjs` is a read-only nightly evidence digest over a time window. By default it ignores PRs merged before the native superagent-lane cutover (`2026-12-22T10:09:00.000Z`), so legacy pilot merges are not mislabelled as missing modern evidence; pass `--cutover <iso>` to audit another point. It collects merged PRs and files from GitHub, reads local superagent review records and host acceptance records, and writes a Markdown report to `nightly/nightly-<date>.md` under the state directory. It flags review loops (`request_changes` before approval), rejected ready claims, missing host/review evidence, and pairs of merged PRs touching the same production/automation file as follow-up candidates. It never creates or approves rules by itself.

The running lesson log lives in `LESSONS.md` at the repository root; lessons count by distinct date and should be promoted through an Environment Pack rule candidate when they recur.

Run it for a window with:

```sh
node scripts/nightly-review.mjs --repo owner/name --since 2026-12-22T00:00:00Z
```

Nightly stage 2 is `scripts/nightly-reflect.mjs`. For the in-plugin scheduled path, `runNightlyWithDsh()` builds the prompt from the stage-1 digest, `LESSONS.md`, active rules and pending/rejected candidates, creates a dedicated DSH Session (`nightly-<date>-<suffix>`) through DSH's `sessionController` using the `chat` preset when available (only web search/fetch tools; fallback `minimal`; otherwise a configured read-only permission preset if one exists), prompts its Agent through the normal DSH agent loop using the configured default model, waits for idle, reads the last durable assistant text from that Session's event log, writes the raw reflection to a temporary file, and then invokes `nightly-reflect.mjs --reflection` to parse it, write `nightly-reflect-<date>.json` plus the Markdown digest, stage rule candidates and auto-promote them. The scheduled path does not spawn Codex. The standalone `nightly-reflect.mjs` CLI still has its old direct-Codex fallback only when invoked without `--reflection`; with `--stage-candidates --auto-promote` it records `decision: { action: 'approved', by: 'nightly-reflection', at, note }` and `appliedRevision`, with no operator click. Nightly may also return at most one gate candidate (validated id/title/command/timeoutSeconds/rationale/caseIds). The Runtime stages it through EnvironmentPack, runs the normal deterministic replay on its cited case snapshots, auto-approves it only when replay passes (`by: nightly-reflection`), and auto-rejects a replay failure; it never auto-approves a gate without a passed replay. It may also return up to two test candidates (`id`, `title`, `path`, complete `content`, `rationale`, `caseIds`); only a safe new `tests/*.spec.ts|tsx|mjs` or `.test.*` path is accepted. The Runtime stores each as a `.proposal.txt` under `nightly/test-proposals/` and records it in the manifest's `testCandidates`; model-generated test code is never auto-applied or auto-executed. Rule-candidate auto-promotion and gate replay decisions are recorded in the run manifest:

The reflection prompt includes active pack rules and all currently pending or rejected rule candidates, including operator notes on rejected candidates, and instructs the analysis agent not to repeat them verbatim. The first two nightly runs produced two wording variants of the same gate-readiness rule (`verify-selected-gates-before-ready` and `green-selected-gates-before-ready`); after review both were rejected and no rule was added: `a36c0682…` as a duplicate of `a7d76129…`, and `a7d76129…` because host acceptance gates run only after a Worker reports ready, making its "host gates passed before ready" wording circular. The underlying observation remains in `LESSONS.md` under `2026-12-24`; a future rule should describe Worker-side local preflight rather than host acceptance state. The live-state backup before that decision is `~/.dsh/state/superagent-prototype/e2e-artifacts/orchestrator-before-candidate-review-2026-12-24.sqlite`.

After that rejection feedback was fed into the prompt, a manual `2026-12-24` nightly run succeeded (stage 1: 4 merged PR / 1 signal; stage 2: 2 lessons / 1 proposed candidate) and proposed `worker-local-preflight-final-head` (`196bef74…`) with a Worker-side local-preflight wording that explicitly says host acceptance status is not a prerequisite for reporting ready. The operator approved it from **Superagent → 标准与复盘** at `2026-12-24T05:36:27Z`; Environment Pack **r11** now contains the enabled rule. A regression test verifies a newly accepted Worker's system prompt includes the approved rule and pack revision, and a live-state rulePrompt check confirmed r11 includes `worker-local-preflight-final-head` with its preflight wording. The old `replay_failed` break-check gate candidate (`ac14e645…`) was separately rejected as stale after its two-case replay remained 1/2 failed.

Nightly stage 2 also parses `LESSONS.md` by `###` lesson heading and counts distinct `## YYYY-MM-DD` dates. Lessons seen on at least three distinct dates are passed to the reflection prompt as promotion candidates; rule candidates staged by that reflection are auto-promoted by default through the same immutable revision path. After a successful reflection, `runNightlyWithDsh()` calls `mergeNightlyLessons()`: new lessons are appended under the local date (duplicate titles on that date are skipped), with `Seen: N days` computed across distinct dates. This writes the repository working copy of `LESSONS.md`; it does not auto-commit or push the change. The current ledger has seven lessons, each seen on one date, so none are due yet.

`scripts/nightly-run.mjs` (`pnpm nightly:run -- --repo <owner/name>`) remains a standalone CLI wrapper for both stages (review, then reflection with `--stage-candidates --auto-promote`, unless disabled). The installed scheduler does not call it: `runNightlyWithDsh()` in `src/app/nightly-scheduler.ts` performs the review child, DSH model reflection and reflection child directly, then writes the same manifest/history shape. Auto-promotion applies only to staged rule candidates and records `by: 'nightly-reflection'`.

Each triggered run also appends one compact JSON record to `nightly/nightly-runs.jsonl` (append-only; includes timestamps, date, ok/FAILED, repository/db, trigger and per-stage exit codes). Per-date digest/reflection/manifest files are the latest run for that local date; `nightly-runs.jsonl` is the per-trigger history to read when a date is re-run manually. The plugin scheduler runs the child with ignored stdio, so per-run stdout/stderr logs are not guaranteed from this path; the manifest and history carry the stage outcome.

The Superagent panel exposes this as the **夜间复盘 / Nightly** tab (`GET nightly`): it renders the append-only trigger history (with manifest fallback for earlier dates), expandable digest/reflection reports with lesson and candidate counts, and the records directory. Each new run records its `sessionId` in the manifest/history; the **打开夜间会话 / Open nightly session** button opens that dedicated DSH Session transcript through the normal `openSession` path. The **立即运行晚上复盘 / Run nightly now** button posts `nightly/run` to the in-plugin scheduler for a manual run (useful before the next scheduled time). It is read-only; auto-promoted rules are shown in **标准与复盘** through the Environment Pack revision/history. Nightly is owned by the in-package Superagent scheduler (`src/app/nightly-scheduler.ts`), which creates a separate DSH Session and Agent for the night reflection; it is not a task issued inside the daytime superagent master Session, keeping the night reviewer independent from the day's decisions. The timer runs while the Superagent plugin/DSH is active and catches up a missed today's run when the plugin next starts; it is not a LaunchAgent and does not run while DSH is closed.

Scheduling is owned by `src/app/nightly-scheduler.ts` inside the Superagent plugin Runtime: a local wall-clock timer defaults to 03:17, a startup after that time catches up today's run if no history/manifest date exists, and the timer is disposed with the Runtime. `DSH_SUPERAGENT_NIGHTLY_AT` can change the time and `DSH_SUPERAGENT_NIGHTLY=0` disables it. The plugin runs the deterministic review/reflection scripts with the configured deployment repo, state DB and nightly directory, passes the owner gh config, and uses DSH `sessionController` to create and prompt a dedicated nightly Session with the current default model. The macOS LaunchAgent and its installer were removed.

`scripts/live-github-smoke.mjs` (`pnpm live-github-smoke -- --repo <dedicated-owner/name> --agent <agent-login> --db <dedicated-state.sqlite> --dry-run`) is the operator driver for a dedicated live test repository. Without `--dry-run` it creates one docs-only smoke Issue (unique `[live-smoke]` stamp), waits for an agent-authored PR linked to the Issue, and requires the README smoke marker, verified host acceptance and approved superagent review from the given state DB at that PR head, a merge commit containing the head, Issue closure, and the `releaseTagFor` merge-scoped Release. It refuses production-repo assumptions: repo and agent are explicit arguments, and it writes nothing to the repository except that single smoke Issue. The dedicated deployment must be configured to watch that repo; this script is not required until a dedicated repository and deployment are provided.

The driver was exercised on 2026-12-23 against the private dedicated repo `yuanpusheng95-afk/dsh-superagent-live-smoke`, seeded with current main and a dedicated temporary DSH Web deployment: Issue #8 (explicitly mentioning the agent) → agent PR #9 (head `4069bc86…`) → verified host acceptance → approved superagent review → merged `7281ccbc…` → Issue #8 closed → Release `dsh-20261223-7281ccbc`. The run exposed and fixed an isolation bug: `orchestrator_merge_pr` now passes `GH_MERGE_STATE_DB` pointing at the runtime's own `machine.stateDir/orchestrator.sqlite`, so an isolated DSH deployment's merge tool verifies its own acceptance/review records rather than the default live state. The smoke issue must mention the agent account explicitly when the deployment's Policy is in `observe` mode; inferred issues are ignored. The private repo cannot use GitHub branch protection on the current plan, so the test relied on the host-owned `gh-merge` evidence checks rather than protected-main enforcement.

`nightly-run.mjs` appends the live smoke as an optional third stage only when both `--live-repo` and `--live-agent` (or `LIVE_GITHUB_SMOKE_REPO` / `LIVE_GITHUB_SMOKE_AGENT`) are configured. The in-plugin scheduler runs the report/reflection path without those optional live flags; the live stage remains an explicit CLI/integration option until a dedicated deployment is running.

```sh
node scripts/nightly-reflect.mjs --digest <nightly-YYYY-MM-DD.md> --stage-candidates
```

## What this lane does not do yet

- The red-test check runs only when a PR adds or changes test files; a production-code change with no test change is refused by the mechanical merge guard. Break-check automation covers the listed operator/unary/literal mutations on added production lines only; it is not a full mutation-testing engine.
- Merge-scoped GitHub release provenance is automated. Semantic-version bumping and deployment/promotion of a built artifact are not implemented. Nightly stage-2 reflection runs from the in-package Superagent scheduler at 03:17 local time (with startup catch-up) and, by default, auto-promotes staged rule candidates into immutable Environment Pack revisions as the independent nightly agent; it remains off the review/merge trust path. Nightly gate candidates require deterministic replay and are auto-approved only when replay passes; `--no-auto-promote` restores proposed-only rule review for the standalone CLI.
- GitHub branch protection requires one independent approving review and the required status check `dsh/superagent-evidence`, but that status is a local evidence mirror posted by the same merge tool, not an independent GitHub CI workflow. Worker Sessions now use the `workspace-write` sandbox with an explicit shared-Git-directory write grant, so they cannot modify host state/scripts through normal sandboxed operations; this is still file-effect confinement, not a separate OS user or read boundary — the owner token and DSH state remain on the same host account, and the GitHub token currently has no `workflow` scope for adding a workflow file.
