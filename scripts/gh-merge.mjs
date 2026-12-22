#!/usr/bin/env node
// Merge CLI for the low-risk copy lane. It implements the subset of `gh pr merge` that the Delivery requirements use:
//   gh-merge pr merge <number> --auto --merge --match-head-commit <sha> --repo <owner/name>
//   gh-merge pr merge <number> --disable-auto --repo <owner/name>
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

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
  console.log('gh-merge: no pending auto-merge to withdraw; the copy reviewer merges atomically after review.')
  process.exit(0)
}
const head = option('--match-head-commit')
if (!head) { console.error('gh-merge: --match-head-commit <sha> is required'); process.exit(2) }
const here = dirname(fileURLToPath(import.meta.url))
const reviewer = join(here, 'copy-review-merge.mjs')
const result = spawnSync(process.execPath, [reviewer, number, '--repo', repo, '--head', head, '--apply',
  '--author', process.env.COPY_AUTOMERGE_AUTHOR || 'yuanps'], { stdio: 'inherit' })
process.exit(result.status ?? 1)
