#!/usr/bin/env node
// Install, inspect or remove a macOS LaunchAgent that runs scripts/nightly-run.mjs once per day.
// The installer only configures scheduling; each nightly run is read-only except for optional proposed rule candidates.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nightlyOptions } from './nightly-run.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const LABEL = 'local.dsh.superagent.nightly'
const XML = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Build the plist for a daily local-time schedule; exported so tests can inspect it without installing anything. */
export function buildPlist(options) {
  const { hour, minute, node, repo, db, outDir, agentBin, ghConfig, logDir } = options
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('--hour must be an integer 0..23')
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('--minute must be an integer 0..59')
  const args = [node, join(ROOT, 'scripts', 'nightly-run.mjs'), '--repo', repo, '--db', db, '--out-dir', outDir]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${args.map(arg => `<string>${XML(arg)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${XML(ROOT)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>${XML(homedir())}</string>
    <key>PATH</key><string>${XML(options.path)}</string>
    <key>NIGHTLY_AGENT_BIN</key><string>${XML(agentBin)}</string>
    <key>CODING_LANE_GH_CONFIG</key><string>${XML(ghConfig)}</string>
    <key>SUPERAGENT_REPOSITORY</key><string>${XML(repo)}</string>${options.liveRepo ? `\n    <key>LIVE_GITHUB_SMOKE_REPO</key><string>${XML(options.liveRepo)}</string>\n    <key>LIVE_GITHUB_SMOKE_AGENT</key><string>${XML(options.liveAgent)}</string>` : ''}
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>${XML(join(logDir, 'nightly-run.out.log'))}</string>
  <key>StandardErrorPath</key><string>${XML(join(logDir, 'nightly-run.err.log'))}</string>
</dict>
</plist>
`
}

function optionsFromArgv(argv = process.argv.slice(2), env = process.env) {
  const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const db = resolve(option('--db') || env.SUPERAGENT_STATE_DB || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'orchestrator.sqlite'))
  const outDir = resolve(option('--out-dir') || join(dirname(db), 'nightly'))
  const repo = option('--repo') || env.SUPERAGENT_REPOSITORY
  if (!repo) throw new Error('--repo or SUPERAGENT_REPOSITORY is required')
  const hour = Number(option('--hour') ?? 3), minute = Number(option('--minute') ?? 17)
  const siblingCodex = join(dirname(process.execPath), 'codex')
  const cleanPath = (env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(segment => segment && !segment.includes('/worker-bin')).join(':')
  return {
    action: argv.find(item => item === '--install' || item === '--uninstall' || item === '--check' || item === '--print') || '--check',
    label: LABEL, repo, db, outDir, hour, minute, liveRepo: option('--live-repo'), liveAgent: option('--live-agent'),
    plist: join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`),
    node: option('--node') || process.execPath,
    agentBin: option('--agent-bin') || env.NIGHTLY_AGENT_BIN || (existsSync(siblingCodex) ? siblingCodex : 'codex'),
    ghConfig: resolve(option('--gh-config') || env.CODING_LANE_GH_CONFIG || join(homedir(), '.config', 'gh')),
    logDir: outDir, path: cleanPath,
  }
}

function main() {
  const options = optionsFromArgv()
  if (options.action === '--print') { process.stdout.write(buildPlist(options)); return }
  if (options.action === '--install' || options.action === '--check') {
    if (!existsSync(options.db)) throw new Error(`state DB not found: ${options.db}`)
    mkdirSync(options.logDir, { recursive: true })
    if (options.action === '--install') {
      const plist = buildPlist(options)
      mkdirSync(dirname(options.plist), { recursive: true })
      writeFileSync(options.plist, plist)
      const uid = userInfo().uid
      spawnSync('/bin/launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' })
      const loaded = spawnSync('/bin/launchctl', ['bootstrap', `gui/${uid}`, options.plist], { encoding: 'utf8' })
      if (loaded.status !== 0) throw new Error(`launchctl bootstrap failed: ${(loaded.stderr || loaded.stdout || '').trim()}`)
      console.log(`installed ${options.plist}\nnightly runs daily at ${String(options.hour).padStart(2, '0')}:${String(options.minute).padStart(2, '0')} local time; repo=${options.repo}`)
    } else {
      const current = existsSync(options.plist) ? readFileSync(options.plist, 'utf8') : ''
      console.log(JSON.stringify({ plist: options.plist, exists: current.length > 0, matches: current === buildPlist(options), repo: options.repo, db: options.db, outDir: options.outDir, hour: options.hour, minute: options.minute }, null, 2))
      if (!current || current !== buildPlist(options)) process.exitCode = 1
    }
    return
  }
  if (options.action === '--uninstall') {
    const uid = userInfo().uid
    spawnSync('/bin/launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' })
    if (existsSync(options.plist)) rmSync(options.plist)
    console.log(`uninstalled ${LABEL}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
