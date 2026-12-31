#!/usr/bin/env node
// Post-merge desktop release acceptance for the Coding lane. After `main` is merged and deployed, select
// desktop-smoke at the release phase for the deployed change set and validate Computer Use evidence bound to
// the exact deployed commit. It never runs as a pre-merge PR gate and never switches the deployment branch.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { finalizeDesktopRelease, planDesktopRelease } from '../src/app/tester-desktop.ts'
import { VerificationPlanSchema } from '../src/verification/plan.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function git(workdir, args) {
  return spawnSync('git', ['-C', workdir, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

/** owner/name from the checkout's GitHub origin remote, when present. */
export function githubRepositoryFromRemote(url) {
  const match = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(String(url ?? '').trim())
  return match?.[1]
}

function repositoryOf(workdir) {
  const result = git(workdir, ['remote', 'get-url', 'origin'])
  return result.status === 0 ? githubRepositoryFromRemote(result.stdout) : undefined
}

export function parseDesktopReleaseArgs(args) {
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  return {
    workdir: resolve(option('--workdir') || ROOT),
    base: option('--base'),
    head: option('--head') || 'HEAD',
    changedPaths: (option('--changed-paths') || '').split(',').map(path => path.trim()).filter(Boolean),
    plan: option('--plan'),
    stateDir: option('--state-dir') || join(homedir(), '.dsh', 'state', 'superagent-prototype'),
    stagingDir: option('--staging-dir'),
    repository: option('--repository'),
  }
}

function main() {
  const args = parseDesktopReleaseArgs(process.argv.slice(2))
  const headResult = git(args.workdir, ['rev-parse', '--verify', `${args.head}^{commit}`])
  if (headResult.status !== 0) throw new Error(`desktop release acceptance could not resolve --head ${args.head}: ${(headResult.stderr || headResult.stdout || '').trim()}`)
  const head = headResult.stdout.trim()
  const checkout = git(args.workdir, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (checkout.status !== 0 || checkout.stdout.trim() !== head) {
    throw new Error(`desktop release acceptance must run on the deployed commit ${head}; ${args.workdir} is at ${checkout.stdout.trim() || 'unknown'}`)
  }
  let base
  let changedPaths = args.changedPaths
  if (args.base) {
    const baseResult = git(args.workdir, ['rev-parse', '--verify', `${args.base}^{commit}`])
    if (baseResult.status !== 0) throw new Error(`desktop release acceptance could not resolve --base ${args.base}: ${(baseResult.stderr || baseResult.stdout || '').trim()}`)
    base = baseResult.stdout.trim()
    const diff = git(args.workdir, ['diff', '--name-only', `${base}...${head}`])
    if (diff.status !== 0) throw new Error(`desktop release acceptance could not diff ${base}...${head}: ${(diff.stderr || diff.stdout || '').trim()}`)
    changedPaths = diff.stdout.split('\n').map(path => path.trim()).filter(Boolean)
  }
  if (!base && !changedPaths.length) {
    throw new Error('Usage: node scripts/desktop-release-acceptance.mjs --base <previously-deployed-sha> [--head <deployed-main-sha>] [--workdir <repo>] [--changed-paths a,b] [--plan <file>] [--state-dir <dir>] [--staging-dir <dir>] [--repository owner/name]')
  }
  const dirty = git(args.workdir, ['status', '--porcelain', '--untracked-files=normal']).stdout.split('\n').map(line => line.trim()).filter(Boolean)
  if (dirty.length) throw new Error(`desktop release acceptance requires a clean deployed checkout at ${head}; dirty: ${dirty.slice(0, 5).join(', ')}`)
  const planPath = args.plan || join(args.workdir, 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
  if (!existsSync(planPath)) throw new Error(`verification plan not found: ${planPath}`)
  const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')))
  const repository = args.repository || repositoryOf(args.workdir)
  const release = planDesktopRelease({ head, ...(base ? { base } : {}), changedPaths, plan, stateDir: args.stateDir,
    ...(repository ? { repository } : {}), ...(args.stagingDir ? { stagingDir: args.stagingDir } : {}) })
  if (!release.required) {
    const reason = `desktop-smoke is not selected for ${changedPaths.length} changed path(s) at release phase`
    console.log(`desktop release acceptance skipped: ${reason}`)
    console.log(`DSH_GATE_RESULT ${JSON.stringify({ status: 'skipped', reason })}`)
    return
  }
  const evidence = finalizeDesktopRelease(release)
  if (!evidence.ok) {
    console.error(`desktop release acceptance FAILED for deployed main ${head}: ${evidence.error ?? evidence.summary}`)
    console.error(`Record Computer Use evidence at ${release.resultPath} and ${release.screenshotPath}, then rerun; fix or roll back the deployed release before accepting it.`)
    process.exitCode = 1
    return
  }
  console.log(`desktop release acceptance passed for deployed main ${head}${base ? ` (base ${base})` : ''}`)
  console.log(`selected: desktop-smoke at release phase for ${changedPaths.join(', ')}`)
  console.log(`evidence: ${evidence.evidencePath}`)
  console.log(`screenshot: ${evidence.screenshot}`)
  console.log(`markers: ${(evidence.markers ?? []).join(', ')}; environmentPack: ${evidence.environmentPack}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
