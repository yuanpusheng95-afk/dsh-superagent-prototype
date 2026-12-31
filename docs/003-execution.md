# 003 Execution

This document follows an accepted Ticket through execution, delivery and recovery. It builds on [001 Domain model](001-domain.md) and [002 Authorization](002-authorization.md).

## Ticket stages

Each open Ticket has one stage, determined by what it is waiting for. Read the table from top to bottom; the first matching row wins.

| Stage | Condition | Panel label |
| --- | --- | --- |
| person / delivery | Delivering an Input to the Executor Session failed; it is retried after 2 seconds, then after a delay that doubles up to a minute, and a success, a new Assignment or the Ticket's end clears it | Input undelivered |
| person / answer | It has an Attention | Awaiting answer |
| person / blocked, failed | The latest Report is `blocked` or `failed`, and no person's message reached the Ticket since | Blocked · Failed |
| working / conflict | Its pull request conflicts with its base branch and its worker is not actively working | Conflict — rebase required |
| working / sync | Its pull request must synchronize with the latest main after a prerequisite closed, and its worker is not actively working | Needs sync with main |
| working / dependency | Its pull request has unresolved prerequisite pull requests, and its worker is not actively working | Waiting for prerequisite PR |
| review | The latest Report is `ready`, and no pull request integration blocker applies | Awaiting superagent review |
| working / queued | No Assignment, or a pending one | Queued |
| idle | The latest Report is `waiting` and no Input reached the worker since, or the Assignment ended | Waiting for a Trigger |
| working | Everything else, including a running Assignment woken by Inputs delivered since its `waiting` Report | Working |

A `person` stage means the Ticket cannot continue without human input. A new human message releases a `blocked` or `failed` Ticket to its Executor, so it moves to the next matching stage, usually `working`. The ticket owner's answer to a `person / answer` Ticket in the main Session's direct chat is such a human Input: the host clears the attention and wakes the worker with the answer.

A `review` Ticket has reported `ready`. The superagent reviews the deliverable and merges its pull request, so it is not waiting for a person and does not count as needing one. It leaves `review` once the latest Report is no longer `ready`, or the Ticket ends.

### Review phases

The review stage is refined by the persisted acceptance, independent-tester run and evidence, superagent-review and pull-request records. Read this table from top to bottom; the first matching row wins.

| Phase | Condition | Panel label |
| --- | --- | --- |
| `revision` | The latest superagent review was `request_changes` at or after the latest `ready` Report for the current head | Awaiting Worker revision |
| `confirm` | The latest superagent review was `approve` at or after the latest `ready` Report for the current head | Awaiting local confirmation |
| `acceptance-result` | The independent tester is enabled, host acceptance is verified for the current head, and its latest tester evidence passed for that head (or its persisted run finished `passed`) | Acceptance result pending |
| `acceptance-timeout` | The independent tester is enabled, host acceptance is verified for the current head, and its latest tester evidence failed by timing out, or its persisted run is stalled/interrupted or past its deadline | Acceptance timed out |
| `acceptance-failed` | The independent tester is enabled, host acceptance is verified for the current head, and its latest tester evidence failed for another reason, or its run finished `failed` | Acceptance failed |
| `acceptance-running` | The independent tester is enabled, host acceptance is verified for the current head, no tester evidence exists yet, and this process confirms the persisted run is actively executing within its deadline | Acceptance running |
| `acceptance-queued` | The independent tester is enabled, host acceptance is verified for the current head, no tester evidence exists yet, and the run is queued for scheduling (or no run record exists yet for a recent `ready` Report) | Queued for acceptance |
| `review` | Otherwise, including a disabled tester or legacy records without structured evidence | Awaiting superagent review |

The latest **accepted** host acceptance record (not a rejected ready claim) supplies the current head and pull request number. A review older than the latest `ready` Report, or for another head, no longer describes the current submission: a Worker that reports `ready` again returns to `acceptance-queued`/`acceptance-running` or `review`.

Each tester run is persisted per Ticket and head under `tester-run:<ticketId>` with its state (`queued`, `running`, `passed`, `failed`, `timed-out` or `stalled`), step, timestamps, deadline and live tester Session id. The Runtime writes `queued` before launching a run, marks it `running` with a deadline once work starts, records the Session id, and writes the terminal state together with the tester evidence. A run that throws before producing evidence is recorded as a failed/timeout result instead of staying active. On shutdown or startup, unfinished runs from a previous process are marked `stalled`; the Runtime resumes pending tester work for open ready Tickets whose verified head still has no tester evidence once the tester component is active. `acceptance-running` is shown only while this process confirms the live task exists and is within its deadline; queued runs waiting more than a minute or interrupted/deadline-exceeded runs are exposed as `acceptance-timeout`, never as "verifying".

After an interrupted, errored or timed-out acceptance run, the main Session can call `orchestrator_retry_acceptance` for the exact current head. The host requeues a fresh run without changing the head or bypassing the gate: while it is active, its newer queued/running state takes precedence over the earlier failed evidence. The host allows at most two infrastructure retries per head, refuses to retry a substantive tester verdict (the Worker must receive findings and produce a new head), and a retry can only ever produce a fresh PASS or FAIL, never a synthetic PASS.

`revision` means the superagent has sent findings back and the Worker is revising; `confirm` shows an approved review that has not merged yet, which in the local build/restart flow is waiting for the operator's confirmation. `acceptance-result` shows a passed tester result the superagent still needs to process, review and merge; `acceptance-timeout` and `acceptance-failed` show a tester result or run failure that the superagent still needs to return to the Worker. These phases describe the same `review` stage: they never count as needing a person in the Briefing.

An `idle` Ticket has finished its turn without an outstanding question. A Trigger on a subscribed Thread can continue it.

## The Executor

Each Ticket gets an Executor Session named `worker-<ticket id>` and a directory named after the Ticket's short name. Directories are created under the configured execution root, which defaults to `<stateDir>/work`. The worker Session is created with that directory as its working directory and no DSH Workspace registration, so ticket worktrees do not appear as Workspaces in the DSH sidebar; the main Session keeps the state directory's Workspace.

DSH 0.4 accounts a Session to a Workspace by id, whatever directory it runs in. The included `dsh-superagent-worker-workspace` component therefore keeps one DSH Workspace, **Worker 会话**, whose directory is the empty `<stateDir>/workers` (a sibling of `work/`, so it contains no ticket worktree). While the component is enabled (the default), it attaches every Worker Session to it: when a Worker Session is created, and when the component starts for the Worker Sessions of open and ended Tickets. Workspace Tree view nests it below the state-directory Workspace, and it is placed directly after that Workspace for the flat view, so Worker Sessions collect in one default-collapsed group instead of the global ungrouped list. When the component is disabled, new Worker Sessions stay ungrouped and existing Workspace registrations are left untouched. A Session that a Workspace accounts follows that Workspace's saved environment, whose directories DSH grants as `workspace-write` roots, so the Worker Workspace must never name a ticket worktree or an ancestor of the worktrees. Workspace registrations that older versions created for ticket directories are deleted at startup, leaving their directories and Session logs intact; the Workspace the Worker Sessions were ungrouped from is then attached to the Worker Workspace.

Executor Sessions run commands without approval as the operator's OS user. Their `dsh-superagent-worker` preset contains the tools needed for work and moves foreground shell commands to background jobs after 5 seconds. This lets a worker receive new messages at the next step instead of waiting for a long command to finish.

The main Session uses `dsh-superagent-router`, with the same 5-second shell and job-wait limits and a smaller tool set for routing. Sessions retain the preset selected at creation. Worker subagents use DeepSeek Harness's `standard` preset.

### Background work and worker slots

When a turn ends with shell jobs or subagents still running, the Ticket keeps its worker slot and stays working. It is not reported as waiting, and the main Session receives no waiting report. A completed job or subagent wakes the Executor with its result in the same slot. Once a turn ends with no background work, the Executor reports waiting normally.

After each turn, background work has at most 30 minutes to finish. At that limit, shell jobs are killed and the Ticket is reported waiting. The report includes the Executor's last words and which jobs were killed or subagents remain active. Subagents are allowed to continue. The Executor reads killed-job results on its next turn.

A handoff to a person frees the slot immediately and leaves the Report in effect. This applies after a `ready` Report or a question, unless another Input arrived since, and after any `blocked` or `failed` Report.

At handoff, subagents stop. Shell jobs, such as a server offered for review, may continue until the Assignment ends. They hold no slot and are exempt from the 30-minute limit, including after later turns. Their completion does not wake the Executor; it reads the results on its next turn.

A person can also start a turn by writing directly in the Executor Session. Its background work follows the same rules.

When an Assignment ends, its shell jobs are killed without waking the Session. Its subagents are released, and any completion turns they wake are dropped. The replacement Assignment and its waiting Inputs start after that shutdown finishes.

Stopping or restarting the plugin inside the DeepSeek Harness process uses the same shutdown path. Inputs not yet taken into Session history are retained. Shutdown waits up to 10 seconds for each worker's background work; a process restart ends that work outright. An Assignment interrupted while busy restarts with a recovery note.

Worker subagents, including nested ones, use DeepSeek Harness's `standard` preset with the worker's permissions. They retain only the worker's allowed work tools, and lose those tools when the Ticket ends. Under `standard`, a shell command moves to the background after 60 seconds. A subagent's jobs are killed when it ends.

### Preparing a Ticket directory

Before the first Assignment, if the Ticket directory does not exist, the prepare command runs once with `sh` in the execution root. It has ten minutes to finish. Without a prepare command, the worker starts in an empty directory.

A failed command fails the Ticket and records its output. A retry or a person's message on one of the Ticket's Threads tries preparation again. A typical command uses `git worktree` to create a checkout. A pull request belongs to the Ticket when its branch's last path segment matches the Ticket's short name.

### Concurrency

A Ticket holds a worker slot from the start of a launch, including preparation, or from the delivery that wakes its idle Executor. It also holds the slot throughout an active turn.

The configured concurrency limit applies to these slots, with one extra slot for a person's message or a status request. Such a wake can use the extra slot when normal slots are full, and takes the next free slot before a new launch. New work therefore cannot prevent a person from continuing an existing Ticket.

Other Inputs, such as CI results, wait for a normal slot. A launch waits in `working / queued` until a slot is free. Launches run concurrently, so a slow prepare command delays only its own Ticket.

### Execution variables

The prepare command and Executor instructions receive the same execution variables. The command reads environment variables; the Executor reads their values and descriptions in its prompt. None contains credentials.

| Variable | Registered by | Value |
| --- | --- | --- |
| `DSH_SUPERAGENT_DIR`, `DSH_SUPERAGENT_NAME`, `DSH_SUPERAGENT_TICKET` | Executor | The Ticket's directory, short name and id |
| `DSH_SUPERAGENT_BLOCKED_COMMANDS` | Executor | Commands the Executor may not run |
| `DSH_SUPERAGENT_GITHUB_REPOSITORY` | GitHub | The repository the Source watches, `owner/name` |
| `DSH_SUPERAGENT_GITHUB_ACCOUNT`, `DSH_SUPERAGENT_GITHUB_COMMIT_EMAIL` | GitHub | The agent account and its commit email |
| `DSH_SUPERAGENT_GITHUB_NUMBER`, `DSH_SUPERAGENT_GITHUB_PR_HEAD` | GitHub | The Issue or pull request that started the Ticket, and its head ref when it is a pull request |
| `DSH_SUPERAGENT_FEISHU_BOT`, `DSH_SUPERAGENT_FEISHU_CHAT` | Feishu | The bot, and the chat that started the Ticket |

Ticket-specific values come from its directory and originating Trigger. Other values come from the current deployment settings. Only the panel can change execution environment settings; text sent to the main Session cannot change the configured shell command.

Workers reach GitHub through the agent account's `gh` and Feishu through the bot's `lark-cli`. Blocked commands fail when invoked by name.

These wrappers and directories establish defaults, not a security boundary. A worker can still execute a program by absolute path.

## Merging

Auto-merge is governed by the **Delivery requirements** prompt. The host has no merge-specific decision logic.

### Pull request dependencies and merge queue

Each pull request a Ticket follows keeps its observed merge-queue state on that follow (`merge`): provider mergeability, prerequisites in merge order, and a pending synchronization request. The GitHub Source detects a stacked prerequisite from an explicit base branch and from commit ancestry or shared branch commits with other open or recently observed pull requests, and records `dependsOn` earliest-first. A prerequisite stays unresolved until its pull request merges or closes.

While a prerequisite is unresolved, a Worker's `ready` report is recorded but host acceptance gates, the independent tester, main-Session review and their notifications are deferred, so an outdated stacked head does not spend acceptance effort. The Ticket shows **Waiting for prerequisite PR**. A conflicting pull request shows **Conflict — rebase required**; after a prerequisite closes or merges, its successors show **Needs sync with main**.

When a pull request conflicts with its base or a prerequisite closes, the Source records a `sync` request and queues one automatic `merge-sync` Input for that observed head and reason. That Input wakes the Worker, which fetches `origin`, rebases the ticket branch onto `origin/main`, resolves conflicts, pushes the new head and reports ready again. The new head clears the stale sync request and must pass host acceptance and independent tester evidence for that exact commit; acceptance, tester evidence or review bound to the earlier head is never reused. `orchestrator_review` approval and `orchestrator_merge_pr` refuse while prerequisites are unresolved, the pull request conflicts with its base, or synchronization is pending.

A ready claim is checked again after host acceptance: if polling recorded a conflict, sync request or prerequisite while the gates ran, the claim is refused or deferred and that newer state is preserved. If the followed pull request's integration state cannot be read from GitHub and no persisted blocker exists, the claim fails closed without running host acceptance, the tester or review.

By default, the Executor never enables auto-merge as the agent account: GitHub attributes the merge to whoever enabled it. Delivery requirements must name another account's CLI for merging. Without one, people merge the pull request.

The default instructions allow auto-merge only for a pull request opened for the Ticket, when it is ready, the required approvals cover the head commit, and additions plus deletions total fewer than 200 lines. Before pushing another revision, the Executor withdraws auto-merge.

Reviews without a body, such as approvals, also arrive as Triggers and can wake an Executor waiting for review. These instructions govern the agent, not GitHub's merge rules. To enforce approvals, require them in branch protection and dismiss stale approvals. Omit the merge CLI or remove the auto-merge paragraph to require manual merging.

## How a Ticket ends

- **Ready without a pull request:** a `ready` Report ends the Ticket as completed.
- **Nothing to do:** an Executor that finds no work for a person to act on, such as a request that does not reproduce or is superseded, reports `dropped`. The Ticket ends without a message, unless a matched rule asks for one, and a person's later message on its Threads resumes it.
### Pull requests

A Ticket follows the pull request it started from once its Executor reports it. It also follows each pull request opened from its branch once reported by the Executor or found by the GitHub Source. Reopened pull requests are followed again.

The Ticket is done when none of the pull requests it opened remain open. If it opened none, all pull requests it follows must be closed. It then ends with the outcome of the last relevant close and keeps its Subscriptions, allowing a later human comment to resume it. Automated merge-lane notices, such as the mirrored superagent approval review and the merged-result gate evidence posted from the owner account, are not human follow-ups: they never wake a Ticket or resume an ended one.

A close does not end the Ticket while resumed, retried or recovered work is unfinished. It also waits if the Executor acknowledged or answered a follow-up it owns but has not since made a non-progress Report or ended a turn after reading that message. A later `ready` or `waiting` Report ends the Ticket once the same pull-request completion rule is satisfied; a recovered worker that finds its pull request already merged and ends its turn waiting does not leave the Ticket idle. After a restart the host ends such Tickets itself (see Restart).

Chat Channels receive one final notice about the pull-request outcome. GitHub already displays the outcome on the pull request itself. Removing a Ticket's Subscription to a pull request also stops it following that pull request.

The `review` stage therefore means a `ready` Report with a pull request; the superagent, not a person, continues it.

### Follow-ups and context Threads

The Executor decides human follow-ups on its Ticket's own Threads. It handles in-scope requests and hands back requests beyond its scope or for another Ticket. Once no Executor owns the message, it becomes a candidate for the main Session. The main Session may otherwise act on the follow-up only to stop work at the person's request.

An Input counts as read after the Session takes it into a step and subsequently reports or ends a turn. When a Ticket ends, unread messages that were not acknowledged, answered or handed back return to Eval, as described in [002 Authorization](002-authorization.md). Read messages left without action, such as thanks, do not.

Threads followed only for context still deliver messages, but do not give the Ticket ownership of human follow-ups or resume ended Tickets. Those messages can be assessed independently.

Sources poll subscribed Threads while a live Ticket subscribes, and for two weeks after the later of the last Trigger and the subscribing Tickets' end. Afterwards, messages arrive only through ordinary intake: GitHub notifications or Feishu live events.

## Failure and recovery

### Executor blocked or failed

When an Executor Session reports `blocked` or `failed`, or fails to start or errors, which records `failed`, the Ticket takes no automatic Input.

A passing failure of the model provider or the network, an HTTP 408, 429 or 5xx or a refused, reset or timed-out connection, is tried again first, three times with a growing backoff: a launch runs again, and a worker whose turn failed is told to go on; a failed prepare command is not tried again.

A worker turn that ends at the output-token limit, including a reasoning-only empty closing reply that the provider reports as one, is not left waiting for a person to send "continue": the Executor automatically sends the worker a short continuation message, at most twice in a row per Assignment, asking it to finish its reply and any missing report. The prompts also require a short non-empty final reply after a report.

Once failed, CI and bot messages are recorded on it, but they are not delivered and do not wake the Session.

Its tools stay available, so a person can continue in the Session directly.

A launch that failed is not tried again on its own.

A person's message, a later Report that is neither `blocked` nor `failed`, or a retry ends the hold.

It is worked out from the stored Reports and Inputs, so a restart keeps it.
### Retry

Available while an open Ticket is in `person / delivery`, `person / blocked` or `person / failed`: a new Assignment, which starts its worker again and takes the Inputs that wait, is the remedy for each.

Once a person's message reached a blocked or failed Ticket, the Executor has the message, so the Ticket shows as working, or as queued when a failed launch starts again, and offers no retry, unless delivering that message failed.

A retry ends the current Assignment and starts a new one in the same Executor Session, directory, branch and pull request.

The Executor model applies only when a Session is created; an existing Session keeps its model.
### Restart

Running Assignments end with "host restarted" and new ones start with a recovery note that tells the Executor to check its directory, git history and GitHub before repeating any outside action, oldest Ticket first. Before they start, the host ends every open Ticket done with the Threads it follows whose work is not unfinished, such as one whose pull request merged while recovered work ran.

Assignments that are waiting, ready, blocked or failed stay as they are, unless an Input reached them after that Report, in which case they start again too.

Sessions, directories, Subscriptions, pending messages and the stored work below survive a restart, and so does the record of which messages each Executor Session took into its history, which a step does once it claimed them and before its model call: a message taken by a turn the restart cut off counts as read once a Report or the end of a turn follows, while one a step claimed but a cancel or error cut off before the history counts as unread.

A retry or a restart gives the new Assignment again the messages delivered to the Assignment it replaces that its Executor Session did not take, which a cancel or a cut-off step may have dropped; a copy still waiting in the Session, kept by a restart or persisted across a crash, is taken out before the new Assignment's first message, so the new delivery is the only copy.
### Stored work

What dsh-superagent does after a decision, such as relaying a candidate, a follow-up or a report to the main Session, launching an Assignment or delivering an Input, is stored first and done afterwards.

A relay or a delivery that fails, such as when its Session cannot be reached, is retried after 2 seconds, then after a delay that doubles up to a minute; a launch that fails fails its Ticket, unless the failure was a passing one, as above.

Each kind of work reports an error among the overview's system problems only after one item failed three times in a row; a failed Input delivery shows on its Ticket instead.

Relays to the main Session keep their order, and so do notices; a failed one holds back the later ones of its kind.
### Source failure

The GitHub Source reads each Issue, pull request and Thread on its own: a failed read keeps its error on its Thread, is read again on the next poll, and counts towards an error of the Source, which it reports after three failed polls in a row by default; any successful poll resets the count.

GitHub answers 404 also when the agent lost access to a private repository, so a 404 is retried.

A notified Issue or pull request whose reads keep failing is dropped a day after its first failed read, and at once when GitHub reports it as deleted; it then no longer fails the poll, its Thread keeps the error, and the Source's state names it.

Its read position stays where it was, so a later notification or a poll of its Thread reads what the failed reads missed.

The Feishu event consumer reports every failure, and polling of subscribed topics keeps each failure on its Thread.

A malformed item in a GitHub list or a Feishu page is skipped, and the Source's state counts it.
### Channel failure

Outgoing messages are stored and sent as stored work, retried with backoff from 5 seconds, doubling up to 300.

A Ticket's messages to one conversation go out in the order they were queued, so its acknowledgement comes before its later answer or result: a message waits while an earlier one of the same Ticket to the same conversation has not gone out, until that one has failed three times in a row and shows as a problem.

Messages of other Tickets, and messages of no Ticket, do not wait for it.

A message with failed attempts is a system problem until it goes out or is withdrawn.

A message is dropped only when its Source no longer listens to the conversation, or when the Source answers that the conversation can never receive it; while its Source is off, it waits.

The Sources answer that for a deleted Issue or a locked conversation on GitHub, and for a recalled message or one Feishu no longer finds on Feishu.

A reply to a review comment that no longer exists goes to the pull request's conversation instead.

A dropped message keeps its record, with when and why it was dropped and the Ticket it was for, so it is never queued again; a dropped acknowledgement reads as dropped, not sent.
### Pause processing

Stops dispatch, new Evals, Eval timeouts, Input delivery and replies; a launch already under way waits until processing resumes.

Sources keep recording Triggers, and a running Executor turn is not interrupted.

A person's message to an ended Ticket waits: the first pass after the pause resumes the Ticket, if its Mandate holds under the Policy then.

An Eval in progress does not expire during a pause; its deadline moves later by the pause's length.
### Invalid configuration

A stored Source configuration that its kind rejects disables that Source instance.
