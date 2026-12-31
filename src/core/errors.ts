/** User-facing error codes mapped to their category ('missing' or 'refused') and English message template. */
export const USER_ERRORS = {
  unknownTicket: ['missing', 'Unknown ticket'],
  unknownProblem: ['missing', 'Unavailable Eval not found'],
  unknownTrigger: ['missing', 'Unknown trigger'],
  unknownAssignment: ['missing', 'Unknown assignment'],
  unknownBlock: ['missing', 'Unknown settings block: {block}'],
  unknownPromptRevision: ['missing', 'Unknown prompt revision {revision}'],
  unknownPromptPart: ['refused', 'Unknown built-in prompt part {part}'],
  ticketEnded: ['refused', 'Ticket has ended'],
  assignmentEnded: ['refused', 'Assignment has ended; a newer assignment owns this ticket'],
  evalFinished: ['refused', 'Eval {eval} has finished or a later eval replaced it; decide the trigger\'s current eval'],
  notAdmissible: ['refused', 'Trigger is not admissible: {reason}'],
  notExplicit: ['refused', 'An accept through orchestrator_route is for explicit requests from allowed senders; assess proactive candidates with orchestrator_eval and orchestrator_eval_decide'],
  ticketStopped: ['refused', 'A person stopped this ticket; new work needs an accept through orchestrator_route'],
  mandateRevoked: ['refused', 'The current policy no longer holds this ticket\'s mandate; new work needs an accept through orchestrator_route'],
  notRetryable: ['refused', 'Only an open ticket can be retried, and only when its worker last reported failed or blocked and no person has sent a message since, or when delivering an Input to its worker failed'],
  sourceThread: ['refused', 'This is the thread the ticket started on; it stays subscribed'],
  followedThread: ['refused', 'This thread is the ticket\'s own, such as its pull request\'s; it stays subscribed'],
  notFollowing: ['refused', 'This ticket does not follow that thread'],
  questionWithResult: ['refused', 'A question for a person cannot also be a ready result or an answer; report it separately'],
  askerWithoutQuestion: ['refused', 'The message that raised a question needs the question it raised'],
  notAsker: ['refused', 'A question must name the person\'s message that raised it, which reached this ticket'],
  notAnswerable: ['refused', 'An answer must name the person\'s question it answers, which reached this ticket'],
  ackEnded: ['refused', 'Ticket ended; do not acknowledge historical requests'],
  notReached: ['refused', 'Trigger does not belong to this worker'],
  handedBack: ['refused', 'This ticket handed that trigger back already'],
  handedBackHere: ['refused', 'The worker of this ticket handed that trigger back as beyond it: accept it as new work, attach it to another ticket, or ignore it'],
  workerDecides: ['refused', 'This message reached ticket {tickets} on its thread: its worker decides whether it belongs there and hands back what does not, which then arrives as a candidate. Only a stop goes through orchestrator_route, with kind stop'],
  ackNoChannel: ['refused', 'Acknowledgement requires an assigned human source message'],
  ackNotPerson: ['refused', 'Use the original human trigger, not a bot, CI or worker report'],
  notReady: ['refused', 'Ticket is not ready for delivery. Keep progress internal and wait for a verified ready report; do not relabel progress as an answer or send it through another channel.'],
  notAttention: ['refused', 'Attention requires the ticket\'s current attention question in human_action. Routine unfinished work stays internal.'],
  notQuestion: ['refused', 'An answer must target the original human question, not a worker report or automated trigger'],
  noAnswer: ['refused', 'No worker answer is ready for this human trigger. Wait for the worker\'s report, or request one with orchestrator_ticket_request_status, which acts only on a worker that reported waiting; ordinary progress cannot be relabelled as an answer.'],
  noChannel: ['refused', 'No reply channel for this ticket or trigger'],
  panelOnlyEnvironment: ['refused', 'The execution environment (ticket directory, prepare command, blocked commands) can only be changed in the management panel'],
  panelOnlyAccounts: ['refused', 'Source fields that setup reads, such as account CLIs, can only be changed in the management panel'],
  setupComplete: ['refused', 'Setup is complete'],
  modelUnavailable: ['refused', 'The {block} model is not available: {error}'],
  promptTooLong: ['refused', 'Prompt configuration exceeds {limit} characters'],
  promptPlaceholders: ['refused', 'The “{part}” template must keep {placeholders}, which the system fills in'],
  promptPartEmpty: ['refused', 'The “{part}” part cannot be empty; reset it to follow its built-in text'],
  sourceNotInstalled: ['refused', 'The {source} Source kind is not installed'],
  noLabels: ['refused', 'This Source has no names to refresh'],
  nothingToSync: ['refused', 'The {source} Source\'s part of the Policy has nothing to sync from, or the Source is off or waiting for setup'],
  reviewNeedsHostAcceptance: ['refused', 'Review requires a verified host acceptance for the current Worker head; wait for the host gate to pass first'],
  reviewHeadMismatch: ['refused', 'The reviewed head {requested} does not match the verified host acceptance head {accepted}'],
  reviewNeedsPullRequest: ['refused', 'Review requires a verified host acceptance recorded for a pull request'],
  reviewNeedsCurrentHostGates: ['refused', 'The latest host acceptance does not cover every gate in the active Environment Pack; the Worker must report ready again'],
  reviewPullNotOpen: ['refused', 'The Worker pull request is not open and non-draft'],
  reviewPullHeadMoved: ['refused', 'The pull request head moved from {reviewed} to {current}; review the new head'],
  reviewPullAuthor: ['refused', 'The pull request author is not the deployment\'s agent account'],
  mergeNeedsApproval: ['refused', 'Mechanical merge requires an approved superagent review recorded for this exact ticket and head'],
  reviewNeedsTestForSource: ['refused', 'Review cannot approve a production source change under src/ without an added or modified test file; record request_changes with findings instead'],
  reviewNeedsTesterEvidence: ['refused', 'Independent acceptance-tester evidence is required for this exact head; wait for the tester result before approving'],
  reviewTesterRejected: ['refused', 'Independent acceptance tester rejected this head: {summary}'],
  mergeNeedsTesterPass: ['refused', 'Mechanical merge requires passing independent acceptance-tester evidence for this exact head'],
  retryNeedsTester: ['refused', 'Retrying independent acceptance requires an open ready Ticket with a current verified host acceptance for the exact head and the acceptance tester component active'],
  retryTesterPassed: ['refused', 'Independent acceptance already passed for this head; approval and merge may proceed through the normal review'],
  retryTesterBusy: ['refused', 'Independent acceptance is already running for this head'],
  retryTesterSubstantive: ['refused', 'The latest independent acceptance failure is a substantive verdict, not an infrastructure interruption; record request_changes with findings so the Worker can fix the head'],
  retryLimit: ['refused', 'Independent acceptance for this head already reached the host retry limit ({limit}); fix the environment or send findings to the Worker'],
  reviewNeedsDependencies: ['refused', 'Review is blocked until prerequisite pull requests merge: {prerequisites}'],
  reviewPullConflicts: ['refused', 'The pull request conflicts with its base branch; the Worker must rebase and report ready before review'],
  reviewPullNeedsSync: ['refused', 'The pull request must synchronize with the latest main after a prerequisite closed; wait for the Worker to push a new head and pass acceptance'],
  mergeNeedsDependencies: ['refused', 'Mechanical merge is blocked until prerequisite pull requests merge: {prerequisites}'],
  mergePullConflicts: ['refused', 'The pull request is not cleanly mergeable ({state}); the Worker must rebase before merge'],
  mergePullNeedsSync: ['refused', 'The pull request must synchronize with the latest main before merge'],
} as const satisfies Record<string, readonly ['missing' | 'refused', string]>
export type UserErrorCode = keyof typeof USER_ERRORS

/**
 * Structured error thrown by Engine parts and application services when a caller request is invalid or references missing state.
 * Tool handlers and HTTP routes inspect its code and missing flag to return appropriate status responses, while the web panel localizes the code.
 */
export class UserError extends Error {
  readonly missing: boolean
  constructor(readonly code: UserErrorCode, readonly values: Record<string, string> = {}) {
    const [kind, text] = USER_ERRORS[code]
    super(text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match))
    this.missing = kind === 'missing'
  }
}
