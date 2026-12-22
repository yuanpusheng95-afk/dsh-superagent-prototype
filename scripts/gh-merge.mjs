#!/usr/bin/env node
// Mechanical merge CLI for the superagent-reviewed lane. It implements the subset of `gh pr merge` that the Delivery
// requirements use:
//   gh-merge pr merge <number> --auto --merge --match-head-commit <sha> --repo <owner/name>
//   gh-merge pr merge <number> --disable-auto --repo <owner/name>
// It never runs a reviewer and never decides on the code. It only executes a merge after two independent host records
// exist for this exact PR head: verified Environment Pack acceptance and an approved superagent review.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { checkHostAcceptance, readReviewDecision } from './host-gate.mjs'

const args = process.argv.slice(2)
if (args[0] !== 'pr' || args[1] !== 'merge' || !/^\d+$/.test(args[2] ?? '')) {
  console.error('gh-merge only supports: pr merge <number> --match-head-commit <sha> --repo owner/name [--auto --merge | --disable-auto]')
  process.exit(2)
}
const number = args[2]
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
const repo = option('--repo') || process.env.DSH_SUPERAGENT_GITHUB_REPOSITORY || process.env.GITHUB_REPOSITORY
if (!repo) { console.error('gh-merge: --repo owner/name is required'); process.exit(2) }
if (args.includes('--disable-auto')) {
  console.log('gh-merge: no pending auto-merge to withdraw; the merge is a single atomic reviewed-head merge.')
  process.exit(0)
}
const head = option('--match-head-commit')
if (!head) { console.error('gh-merge: --match-head-commit <sha> is required'); process.exit(2) }
const prNumber = Number(number)
const hostAcceptance = checkHostAcceptance({ prNumber, head })
if (!hostAcceptance.verified) {
  console.error(`gh-merge: host gate not verified for PR #${number} at ${head}: ${hostAcceptance.reason}. The Worker must report ready and wait for verified host acceptance before the superagent reviews and merges.`)
  process.exit(1)
}
const review = readReviewDecision({ ticketId: hostAcceptance.ticketId, head, prNumber })
if (!review.approved) {
  console.error(`gh-merge: no approved superagent review for PR #${number} at ${head}: ${review.reason}. The merge CLI does not review; the superagent must record its approval on this head.`)
  process.exit(1)
}
console.log(`gh-merge: host acceptance ${hostAcceptance.acceptanceId} and superagent review ${review.reviewId} verified for ${head}.`)
const here = dirname(fileURLToPath(import.meta.url))
const author = process.env.COPY_AUTOMERGE_AUTHOR || 'yuanps'
const codeMerge = join(here, 'code-merge.mjs')
const mergeArgs = [codeMerge, number, '--repo', repo, '--head', head, '--author', author]
const workdir = process.env.GH_MERGE_WORKDIR || hostAcceptance.directory
if (workdir) mergeArgs.push('--workdir', workdir)
const merged = spawnSync(process.execPath, mergeArgs, { stdio: 'inherit' })
process.exit(merged.status ?? 1)