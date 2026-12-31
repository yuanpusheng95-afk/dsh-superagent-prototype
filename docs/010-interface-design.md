# 010 Interface design: evidence-first control room

This document builds on [000 Philosophy](000-philosophy.md), [005 Panel](005-panel.md), and [009 Coding Environment Pack](009-coding-environment.md). It records the visual and interaction direction used for the Environment settings and the intended direction for the rest of the panel.

## A calm control room, not a settings junk drawer

The panel is where a person spends attention on an agent that is already running many things. The interface should lead with decisions and evidence, not decoration or implementation detail.

The visual direction is **quiet evidence-first**:

- **Primary reading column.** One column of content, bounded width, with short section headings and generous vertical rhythm.
- **Status before detail.** A status word and a small physical mark appear before IDs and raw command output. Healthy states stay visually quiet; rejected, failed and pending decisions carry the only strong color.
- **Evidence looks like evidence.** Commits, commands and replay outcomes use mono type and code surfaces, not prominent filled cards.
- **One surface per task.** Avoid nested cards. A page has a light page canvas, section headings, and grouped rows; only a form opens as a raised inline panel.
- **Native DSH language.** Typography, spacing, corners, borders, elevations and color come from DSH `--dsw-alias-*` tokens. The same structure must hold in light and dark themes and at narrow widths.

## The four questions of the Environment page

The Environment settings answers, in order:

1. **What is protecting this repository right now?** The active revision, its origin and effective rules/gates.
2. **What evidence do we have?** Acceptance and rework cases, each tied to a commit.
3. **What is waiting for a human decision?** Candidate rules and gates, replay results and approve/reject actions.
4. **How did we get here, and can we safely undo it?** Immutable revision history and rollback.

The settings groups live in a top horizontal tab bar over a bounded, centered reading column (up to 1120px).
The Environment group opens on the approved overview: its section heading and actions, the active pack as the main
hero card, four metric cards (rules, gates, cases, pending candidates), a two-column panel pair (rules and gates with
a gates/rules switch, and the recent version trail), then the pending-candidates panel. Cases, the full candidate
list with replay/approve/reject actions, and the complete version history with rollback open as focused views from
the overview, keeping the same real data and actions described below.

Those are four questions rather than four long stacked cards:

```text
Environment
┌──────────────────────────────────────────────────────────────┐
│ ACTIVE PACK                                         r2 rollback│
│                     Rules 0   Gates 0   Cases 2   Pending 0   │
└──────────────────────────────────────────────────────────────┘
  Active pack   Cases   Candidates & replay   History          [ + Propose ]

  Acceptance gates                     [Not configured]
  ┌──────────────────────────────────────────────────────────────┐
  │ (icon) gate name                  [gate-id]       300 seconds │
  │ $ command in a quiet code surface                             │
  └──────────────────────────────────────────────────────────────┘
```

### Active pack

The hero is a single low-contrast surface: the revision is the largest numeric element, the origin is a small semantic tag, and four compact metrics describe the environment. It has no decorative illustration or gradient.

Gates are listed before rules because executable checks are the stronger promise. A gate row shows its name, stable id, timeout and command. A rule row shows its title, id and full text. Empty states explain why the list matters and offer the next concrete action, without filling the page with large illustrations.

### Cases

Cases are displayed as evidence rows: a semantic tag (`gate_rejected`, `gate_verified`, `human_rework`, `human_accepted`), title, summary, and a meta line with ticket, exact commit snapshot and tags. IDs are secondary and shortened in the list.

Recording a human case is an on-demand inline form: type, optional Ticket, title, tags, summary and reason. The form uses labelled fields in a two-column grid and collapses after saving. It is never a permanent form bolted under every list.

### Candidates and replay

Candidates are decisions waiting for a person, not another list of settings. Each candidate card has:

1. proposal type icon and title;
2. status tag, stable id, linked case count and age;
3. rationale (why this exists);
4. the exact rule text as a quote or the exact command as code;
5. a quiet replay panel: pass/fail icon per case, expected vs actual, and detailed error only when the result is wrong;
6. right-aligned actions: Replay (or Mark reviewed for a rule), Approve only when eligible, Reject as a quiet destructive alternative.

The propose form is open only when requested. It starts with the type and title, then the minimal fields for that type: rule text or command + timeout. Relevant cases are multi-select rows showing kind and commit; unavailable snapshots are called out before submission. The submit button is disabled until the required fields exist.

### History

History is a timeline, newest first. Each entry has a compact `rN` badge, source (baseline, candidate approved, rollback), date, counts, candidate/rollback reference and optional note. The active revision has a very light brand tint and an `Active` tag; past revisions expose a quiet outline rollback button. Rollback copies history forward; the page text says so explicitly.

## Acceptance gates inside Execution settings

The gate editor uses a two-line row per gate instead of a five-column horizontal form:

- line one: labelled gate id, display name, timeout and a small remove icon;
- line two: the full-width command in a mono textarea;
- list footer: a compact outline `+ Add acceptance gate` button.

This preserves scannability for short metadata while giving arbitrary shell commands the width they need. The `requireGates` switch is a simple labelled checkbox with a separate explanatory hint. The editor uses the same form surfaces, radii and spacing as other Execution settings.

## Ticket acceptance evidence

Host acceptance evidence is a folded detail on the Ticket page. It renders as evidence rows, newest first: verification status tag, time, short commit, summary, then one line per executed gate with pass/fail mark, duration and command; failing gates reveal a capped mono output tail. The Worker's own narrative stays the main summary; host evidence is visibly separate.

When a Ticket follows a pull request with observed merge-queue state, the Ticket page shows its current PR mergeability, prerequisite PRs in merge order with pending/merged/closed markers, and any required synchronization with main. Work rows use distinct stage labels for waiting on a prerequisite PR, conflict rebase and main synchronization instead of showing review while the head is not mergeable or ready for review.

## Content rules

- **Say what happened, then why it matters, then what to do.** A title such as “No active acceptance gates” is followed by one sentence connecting a gate to replay and approval.
- **Use concrete nouns.** “Accepted snapshot must pass; rejected snapshot must fail” rather than “quality controls are applied”.
- **No unexplained internal identifiers.** Short display titles come first; ids appear in mono chips or folded details.
- **Warnings are specific and actionable.** A failed replay names the case, expected outcome, actual outcome and the first useful error line.
- **Do not pretend automation is complete.** Rules require manual review; the UI explicitly says there is no deterministic replay for them.

## Interaction and accessibility

- Tabs are native buttons with `role="tab"`, `aria-selected` and explicit labels; counts are visual only.
- Forms are real forms; labels are associated with controls; every icon-only remove button has an accessible title and label.
- All controls are keyboard reachable and use visible focus rings from DSH tokens.
- Hover reveals no information that is required to decide.
- At container width ≤ 760px, the hero stacks, metrics become a four-up strip, form grids become one column and candidate actions move below the title. At ≤ 640px, the gate editor compresses gracefully instead of overflowing the settings column.
- `prefers-reduced-motion` disables the small panel entrance animation.
- The CSS uses one rule per line and classes only when used by a component, matching the project's style tests.

## Relationship to the rest of the panel

### Briefing (Duty Desk route): the daily surface

The panel now opens on a **简报 / Briefing** (`packages/dsh-superagent-client/src/duty.tsx`, internal route `duty`) rather than a settings page. It keeps the dsh-superagent domain model unchanged and changes what is shown first:

- **简报 / Briefing** — a deterministic briefing computed from `GET overview`: 24-hour request flow, open Tickets, Source health, Environment summary and at most one decision brief for the highest-priority Ticket waiting on a person. A Ticket whose Worker reported `ready` is waiting for the superagent's review and merge, not for a person, so it is not counted as needing you and no decision brief is made for it; its refined review phase, including an approved local build/restart confirmation wait, appears in the Work list and dossier. When more than one Ticket needs a person, the remaining waiting Tickets appear below the brief with their source, status, reason and a way into the Ticket dossier. Its "Supervisor note" is derived from real host acceptance records; it is not a fabricated AI quote. When nothing waits, the page stays quiet.
- **工单档案 / Ticket dossier** — the real Ticket detail with request preview, host acceptance evidence and gate receipts, deliverable links, Worker Session shortcut, retry/stop controls, and an execution trail built from Assignments, Reports, merge-sync inputs, acceptance records with per-gate breakdowns, independent acceptance verdicts and run states, and superagent reviews, each with its time, commit and outcome summary.
- **工作 / Work** — the open and ended Tickets grouped by whose attention they need, with a separate **审查与验收 / Review & acceptance** bucket for the review stage. Inside that bucket, and under All, ready Tickets are split into separate sections and a secondary row of phase filter chips when Tickets are active, refined into queued for independent acceptance, independent acceptance running, acceptance timed out or failed, a passed acceptance result awaiting supervisor processing, awaiting superagent review, awaiting Worker revision, or awaiting local confirmation; conflicting or dependency-blocked PRs appear under Working with their own labels. The running state is shown only while the tester run is actually executing; an unscheduled or interrupted run is exposed as queued or timed out. Each row shows the phase pill and a sentence naming whom or what it waits for, ordered with local confirmation, pending acceptance results and failed/timed-out acceptance first.
- **来源 / Sources** — real Source lifecycle, health and 24-hour counts, with links to the existing Source settings.
- **标准与复盘 / Standards & learning** — pending Environment candidates with their real case or replay evidence and existing replay/approve/reject endpoints. The full Environment editor, cases, history and proposals remain available as the secondary management surface.

The persistent **总管 / Supervisor** button opens the existing real main Session through the host's `openSession`; the chat drawer in the design prototype is intentionally not emulated in phase 1. A **设置 / Settings** navigation entry opens the existing settings content inside the same Briefing shell through the internal `preferences` route, with its own group navigation; source and environment management links stay inside this shell. The old top-level tab strip and the previous "More" menu are no longer part of the user-facing navigation. Legacy modules stay in the codebase temporarily for routes that have not yet been migrated (Trigger/Eval diagnostics and the legacy Ticket/Settings pages), but they are not linked from the primary surface.

The Briefing uses its own scoped `--d-*` variables mapped onto DSH `--dsw-alias-*` tokens, so it follows the host's light and dark themes instead of maintaining separate theme state. Layout adapts through a container query on the app, not the browser viewport. Sample data and interactive mock drawers exist only under `preview/`.

The longer-term direction is to apply the same three-level hierarchy everywhere:

1. **Decision surface** — what needs a person now, with one primary action.
2. **Evidence surface** — what happened, tied to commits, sessions, channels and results.
3. **Configuration surface** — policy, environment and execution settings in bounded, labelled forms.

Overview remains the decision surface; Trigger, Eval and Execution are evidence surfaces; Settings is the configuration surface. Environment is a distinct settings group because it owns a different question: how engineering work is constrained locally and improved over time, not who may request work (Policy/Eval) or how a Worker is launched (Execution).

This document describes the implemented Environment page and acceptance-gate editor; the same visual language is the recommended baseline for the next redesign pass over the older Execution, Source and Prompt screens.

## Workspace v2: DSH-native sidebar workspace

The next UI pass moves the daily use surface away from a landing-page hero into a compact workspace that sits naturally inside DSH:

- a persistent left sidebar carries the Superagent identity, repository, five primary destinations and Settings; the active item uses the DSH brand token, with icons for faster scanning;
- the main workspace has a quiet context bar and a bounded reading column (max 1120px); typography is native sans, using DSH label, border, surface and brand tokens rather than a serif display face or decorative gradient;
- the Briefing adds a four-cell KPI strip (needs you, running, queued, 24h requests), keeps its evidence-first decision brief and runtime status, and uses smaller display type with calmer spacing so decisions stay above the fold;
- the Briefing's **Runtime health & effectiveness** section is computed from the same real `GET overview` response: persisted problems (blocked, failed or Input-delivery-failed Tickets, Tickets in the review pipeline with their refined waiting phase, a latest host acceptance rejected by gates, error Sources, and the latest Nightly run within the last seven days when it failed or could not publish — a later successful run clears earlier Nightly alerts, while a still-failing latest run remains visible) render first with a direct action to the Ticket dossier, Sources or Nightly page, and a healthy lane collapses to one quiet all-clear row; beside it, a compact seven-day effectiveness list counts newly opened, merged and currently open Tickets, Assignments and rework passes, host acceptance and gate outcomes, superagent review outcomes, and Nightly lessons and candidates. It reads only persisted records and never estimates unrecorded metrics;
- the Nightly page is a real two-column workspace: a summary strip (runs, reports, latest result, records directory), a trigger history panel and a report panel with structured report rows and test-proposal cards; its layout is driven by `d-nightly-*` classes instead of inline styles;
- Work has lifecycle filter chips with counts (all / needs you / review & acceptance / working / waiting / ended), so ended tickets no longer crowd the active view; review-stage rows show a refined phase pill and waiting sentence, and the dossier repeats the phase and waiting sentence under its title; the dossier and source rows use quiet bordered surfaces and clearer evidence groups;
- Preferences renders the existing settings controls inside a two-column sidebar-and-content shell (sticky category nav on wide screens, wrapping chips on narrow screens), with bordered form sections reusing the same tokens;
- the sidebar collapses into a horizontal scrollable navigation strip at container width ≤ 820px; the brief and Nightly columns stack at the same breakpoint.

The existing routes, API calls, accessible names and evidence fields are unchanged. Legacy settings and evidence views still use the shared `dt-*` primitives inside the same workspace shell.
## Direct supervisor requests

The orchestrator has a host-owned `orchestrator_create_issue` tool for a person who states a work request directly in the supervisor chat. The host records the request as an owner-authored GitHub Issue mentioning the deployment agent, then the normal GitHub Source / Ticket / Worker / host-gate / superagent-review flow takes over. The orchestrator still cannot edit code or run shell commands, so direct chat is an entry point rather than a bypass of isolation. If the user has already provided the agent mention, it is not duplicated. When the ticket owner answers a ticket's current attention question in the supervisor chat, `orchestrator_ticket_answer` records that answer as a human Input; the attention clears and the worker wakes, so the answer need not be repeated on the source thread.
