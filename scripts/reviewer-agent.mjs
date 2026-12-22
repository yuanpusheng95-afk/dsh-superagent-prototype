#!/usr/bin/env node
// Independent Reviewer Agent for pull requests: a separate Codex session reviews a read-only snapshot of the PR head,
// then the repository owner identity records its APPROVE / REQUEST_CHANGES verdict on the exact reviewed head.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Last machine-readable verdict line in the reviewer's final answer; anything else fails closed. */
export function parseVerdict(text) {
  const lines = String(text ?? '').trimEnd().split(/\r?\n/)
  const last = lines.at(-1)?.trim() ?? ''
  const match = last.match(/^VERDICT:\s*(APPROVE|REQUEST_CHANGES)$/)
  if (!match) return undefined
  return lines.slice(0, -1).some(line => /^\s*VERDICT:/.test(line)) ? undefined : match[1]
}

/** Build the review brief a Reviewer Agent reads before inspecting the checked-out snapshot. */
export function reviewBrief({ repo, pr, issues, files }) {
  const list = issues.map(issue => `## Issue #${issue.number}: ${issue.title}\nState: ${issue.state}; author: @${issue.user?.login}\n\n${issue.body ?? ''}`).join('\n\n')
  const patches = files.map(file => `### ${file.filename} (${file.status}, +${file.additions} -${file.deletions})\n${file.patch ?? '(binary or no textual patch)'}`).join('\n\n')
  return [
    `# Review brief for ${repo} PR #${pr.number}`,
    '',
    `Title: ${pr.title}`,
    `Author: @${pr.user?.login}; base: ${pr.base?.ref}; head: ${pr.head?.sha}`,
    `Changed files: ${files.length}; additions/deletions: ${pr.additions}/${pr.deletions}`,
    '',
    '## Linked source Issues',
    '',
    list || '(none)',
    '',
    '## PR description',
    '',
    pr.body ?? '(empty)',
    '',
    '## Diff',
    '',
    patches || '(no patch)',
    '',
  ].join('\n')
}

const codexBinary = () => process.env.CODEX_BIN || (existsSync('/Users/zzsy/.nvm/versions/node/v22.22.0/bin/codex')
  ? '/Users/zzsy/.nvm/versions/node/v22.22.0/bin/codex' : 'codex')

function parseArgs(argv) {
  const options = { apply: false, reviewer: undefined, head: undefined, configDir: process.env.COPY_REVIEWER_GH_CONFIG || `${process.env.HOME}/.config/gh` }
  const numbers = []
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]
    if (value === '--apply') options.apply = true
    else if (value === '--dry-run') options.apply = false
    else if (value.startsWith('--')) options[value.slice(2)] = argv[++i]
    else if (/^\d+$/.test(value)) numbers.push(Number(value))
    else throw new Error(`Unknown argument: ${value}`)
  }
  if (numbers.length !== 1 || !options.repo) throw new Error('Usage: node scripts/reviewer-agent.mjs <pr> --workdir <checked-out-head> --repo owner/name [--reviewer login] [--head sha] [--apply|--dry-run]')
  return { number: numbers[0], options }
}

async function main() {
  const { number, options } = parseArgs(process.argv.slice(2))
  const repo = options.repo
  const reviewer = options.reviewer || repo.split('/')[0]
  const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', reviewer], {
    env: { ...process.env, GH_CONFIG_DIR: options.configDir }, encoding: 'utf8',
  }).trim()
  if (!token) throw new Error(`No GitHub token for reviewer ${reviewer}`)
  return reviewAndRecord({ number, repo, reviewer, token, expectedHead: options.head, apply: options.apply, workdir: options.workdir })
}

async function reviewAndRecord({ number, repo, reviewer, token, expectedHead, apply, workdir }) {
  const base = `https://api.github.com/repos/${repo}`
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
  async function json(method, path, body) {
    let lastError
    for (let attempt = 0; attempt < 3; attempt++) {
      let response
      try {
        response = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(45_000) })
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : ''
        lastError = new Error(`${method} ${path}: fetch failed${cause}`)
        if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); continue }
        throw lastError
      }
      const text = await response.text()
      if (response.ok) return text ? JSON.parse(text) : {}
      if (response.status >= 500 && attempt < 2) { await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1))); continue }
      throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 400)}`)
    }
    throw lastError
  }
  const pr = await json('GET', `/pulls/${number}`)
  if (pr.state !== 'open' || pr.draft) throw new Error(`PR #${number} is not open and non-draft`)
  if (pr.base?.ref !== 'main') throw new Error(`PR #${number} does not target main`)
  if (expectedHead && pr.head?.sha !== expectedHead) throw new Error(`PR #${number} head ${pr.head?.sha} is not the requested reviewed commit ${expectedHead}`)
  if (!workdir) throw new Error('--workdir with the checked-out PR head is required')
  const refs = [...new Set([...(pr.body ?? '').matchAll(/#(\d+)\b/g)].map(match => Number(match[1])))]
  const issues = []
  for (const ref of refs) {
    const issue = await json('GET', `/issues/${ref}`)
    if (!issue.pull_request) issues.push(issue)
  }
  const files = await json('GET', `/pulls/${number}/files?per_page=100`)
  const temp = mkdtempSync(join(tmpdir(), 'dsh-reviewer-'))
  try {
    const head = spawnSync('git', ['-C', workdir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    if (head.status !== 0 || head.stdout.trim() !== pr.head.sha) throw new Error(`Workdir ${workdir} is not checked out at PR head ${pr.head.sha}`)
    const archive = join(temp, 'source.tar')
    const packed = spawnSync('git', ['-C', workdir, 'archive', '--format=tar', pr.head.sha], { maxBuffer: 64 * 1024 * 1024 })
    if (packed.status !== 0) throw new Error(`Could not archive reviewed head: ${String(packed.stderr ?? '')}`)
    writeFileSync(archive, packed.stdout)
    const unpack = spawnSync('tar', ['-xf', archive, '-C', temp], { encoding: 'utf8' })
    if (unpack.status !== 0) throw new Error(`Could not extract reviewed snapshot: ${unpack.stderr}`)
    const root = temp
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' })
    if (init.status !== 0) throw new Error(`Could not initialise review workspace: ${init.stderr}`)
    writeFileSync(join(root, 'review-brief.md'), reviewBrief({ repo, pr, issues, files }))
    const verdictPath = join(temp, 'verdict.txt')
    const prompt = [
      'You are the independent Reviewer Agent for a software change in this repository.',
      'Review only; never modify files or configuration.',
      `Read review-brief.md in the current working directory. It contains linked Issues, the PR description, and the diff.`,
      `Inspect files in this snapshot as needed. Repository instructions (AGENTS.md and docs) apply unless they conflict with this review task.`,
      'Check: (1) the change implements the linked Issue accurately and stays in scope; (2) correctness, regressions, security, data loss and compatibility; (3) tests or documentation evidence appropriate to the risk; (4) no unrelated changes or credentials.',
      'Approve only when there are no blocking findings. If anything must change before merge, request changes and name concrete file-level findings.',
      'Do not run mutating commands. If you run checks, keep to read-only inspection.',
      'Your final answer must end with exactly one machine-readable line:',
      'VERDICT: APPROVE',
      'or',
      'VERDICT: REQUEST_CHANGES',
    ].join('\n')
    const started = Date.now()
    const result = spawnSync(codexBinary(), ['exec', '--ephemeral', '-s', 'read-only', '-C', root, '-o', verdictPath, prompt], {
      encoding: 'utf8', timeout: 480_000, maxBuffer: 16 * 1024 * 1024,
    })
    if (result.error) throw new Error(`Reviewer Agent could not run: ${result.error.message}`)
    if (result.status !== 0) throw new Error(`Reviewer Agent failed with exit ${result.status}: ${(result.stderr || result.stdout || '').slice(-1200)}`)
    const verdictText = existsSync(verdictPath) ? readFileSync(verdictPath, 'utf8').trim() : ''
    const verdict = parseVerdict(verdictText)
    if (!verdict) throw new Error(`Reviewer Agent returned no unambiguous VERDICT line. Final answer:\n${verdictText.slice(-2000)}`)
    const body = [`This is by an automated agent, not a human.`, '', `Independent Reviewer Agent verdict: **${verdict}** (reviewed head \`${pr.head.sha}\`; ${Math.round((Date.now() - started) / 1000)}s).`, '', verdictText.slice(0, 12_000)].join('\n')
    console.log(`PR #${number}: Reviewer Agent verdict ${verdict} on ${pr.head.sha}`)
    console.log(verdictText.slice(0, 2500))
    if (apply) {
      await json('POST', `/pulls/${number}/reviews`, { commit_id: pr.head.sha, event: verdict === 'APPROVE' ? 'APPROVE' : 'REQUEST_CHANGES', body })
    }
    return { verdict, head: pr.head.sha, body, summary: verdictText }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(result => { if (result.verdict !== 'APPROVE') process.exitCode = 1 })
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}
