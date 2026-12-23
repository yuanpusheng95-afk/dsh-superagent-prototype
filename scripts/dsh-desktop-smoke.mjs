#!/usr/bin/env node
// Packaged DeepSeek Harness.app smoke for an EXCLUSIVE desktop session. The app has a single-instance lock and no
// supported isolated userData override, so the runner refuses while a live desktop main process is running.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_APP = '/Applications/DeepSeek Harness.app'
const DEFAULT_SEED = join(ROOT, 'deployments/superagent-prototype-coding-lane/ui-smoke-seed.sqlite')

/** Return desktop main processes (Helpers are excluded) that would hold the single-instance lock. */
export function runningDesktopMain(appPath, psOutput) {
  const executable = join(appPath, 'Contents', 'MacOS', 'DeepSeek Harness')
  return String(psOutput).split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!match) return []
    const [, pid, command] = match
    if (command === executable) return [{ pid: Number(pid), command }]
    return []
  })
}

export function desktopSmokeOptions(argv = process.argv.slice(2), env = process.env) {
  const option = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  return {
    app: option('--app') || env.DSH_DESKTOP_APP || DEFAULT_APP,
    profile: option('--profile-dir') || env.DSH_DESKTOP_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop'),
    seed: option('--seed-db') || DEFAULT_SEED,
    outDir: option('--out-dir') || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'e2e-artifacts'),
    timeoutSeconds: Number(option('--timeout-seconds') || 45),
    preflightOnly: argv.includes('--preflight-only'),
  }
}

function processList() { return spawnSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout }

async function main() {
  const options = desktopSmokeOptions()
  if (!existsSync(join(options.app, 'Contents', 'MacOS', 'DeepSeek Harness'))) throw new Error(`packaged DSH Desktop app not found: ${options.app}`)
  const blocking = runningDesktopMain(options.app, processList())
  if (blocking.length) {
    throw new Error(`DSH Desktop is already running (main pid ${blocking.map(item => item.pid).join(', ')}); packaged smoke requires an exclusive app instance because DSH Desktop has no isolated userData override. Quit it or run in a dedicated macOS test session.`)
  }
  if (options.preflightOnly) { console.log(JSON.stringify({ ok: true, exclusive: true, app: options.app })); return }
  if (!existsSync(options.profile)) throw new Error(`desktop profile not found: ${options.profile}`)
  if (!existsSync(options.seed)) throw new Error(`seed DB not found: ${options.seed}`)
  if (!Number.isFinite(options.timeoutSeconds) || options.timeoutSeconds <= 0) throw new Error('--timeout-seconds must be positive')
  const temp = mkdtempSync(join(tmpdir(), 'dsh-desktop-smoke-'))
  const home = join(temp, 'home'); const profile = join(home, 'profiles', 'desktop'); const state = join(temp, 'superagent-state')
  mkdirSync(join(home, 'profiles'), { recursive: true }); mkdirSync(state, { recursive: true })
  const resultPath = join(options.outDir, `dsh-desktop-smoke-${new Date().toISOString().slice(0, 10)}.json`)
  const result = { ok: false, app: options.app, pid: null, profileIsolated: true, stateIsolated: true, desktopUserDataIsolated: false, pluginLoaded: false, windowCheckedByCua: false, error: null, startedAt: new Date().toISOString() }
  let child
  try {
    cpSync(options.profile, profile, { recursive: true, verbatimSymlinks: true })
    const seed = new DatabaseSync(options.seed, { readOnly: true }); seed.close()
    cpSync(options.seed, join(state, 'orchestrator.sqlite'))
    const patchPath = join(profile, 'cordis.patch.yml'); let patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '[]\n'
    patch = patch.replace(/stateDir:\s*[^\n]+/g, `stateDir: ${state}`)
    if (!patch.includes('id: dsh-superagent-github')) patch += '\n- id: dsh-superagent-github\n  disabled: true\n'
    if (!patch.includes('id: dsh-superagent-feishu')) patch += '\n- id: dsh-superagent-feishu\n  disabled: true\n'
    writeFileSync(patchPath, patch)
    const executable = join(options.app, 'Contents', 'MacOS', 'DeepSeek Harness')
    const log = join(temp, 'app.log')
    child = spawn(executable, [], { env: { ...process.env, DSH_HOME: home, DSH_DESKTOP_DIAGNOSTIC_FILE: join(temp, 'desktop-diagnostic.log') }, stdio: ['ignore', 'pipe', 'pipe'] })
    result.pid = child.pid
    child.stderr?.on('data', data => appendFileSync(log, data)); child.stdout?.on('data', data => appendFileSync(log, data))
    const deadline = Date.now() + options.timeoutSeconds * 1000
    let loaded = false
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`DSH Desktop exited before plugin became ready (exit ${child.exitCode})`)
      const db = join(state, 'orchestrator.sqlite')
      if (existsSync(db)) {
        try {
          const check = new DatabaseSync(db, { readOnly: true })
          const row = check.prepare("SELECT value FROM kv WHERE key = 'runtime:masterId'").get(); check.close()
          if (row) { loaded = true; break }
        } catch { /* DB may still be initializing */ }
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (!loaded) throw new Error(`DSH superagent plugin did not initialize within ${options.timeoutSeconds}s; app log: ${existsSync(log) ? readFileSync(log, 'utf8').slice(-1000) : '(empty)'}`)
    result.pluginLoaded = true
    result.ok = true
    result.finishedAt = new Date().toISOString()
    mkdirSync(options.outDir, { recursive: true }); writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
    result.finishedAt = new Date().toISOString()
    mkdirSync(options.outDir, { recursive: true }); writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n')
    throw error
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve) }) }
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 })
}
