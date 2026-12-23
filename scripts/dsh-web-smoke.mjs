#!/usr/bin/env node
// Isolated DSH Web UI smoke for the Coding lane. It clones the local web profile into a temp DSH_HOME, adds this
// checkout's dsh-superagent bundle, starts a private DSH Web process, and drives the authenticated UI with ego-browser.
// It never uses the live DSH state or owner credentials, and it never approves/merges anything.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REQUIRED_LABELS = ['简报', '工作', '来源', '标准与复盘']

function startServer({ dshHome, env }) {
  const bin = join(env.DSH_INSTALL_DIR, 'lib', 'bin.js')
  if (!env.DSH_NODE_EXECUTABLE) throw new Error('DSH_NODE_EXECUTABLE is not set')
  // The installed CLI can live inside an Electron ASAR that ordinary Node existsSync cannot inspect.
  const child = spawn(env.DSH_NODE_EXECUTABLE, [bin, '--profile', 'web', '--no-open', '--port', '0'], {
    env: { ...env, DSH_HOME: dshHome, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolvePromise, reject) => {
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`DSH Web did not print its login URL within 40s. ${stderr.slice(-800)}`)) }, 40_000)
    const onData = chunk => {
      stdout += chunk.toString()
      const match = /^dsh web: (https?:\/\/\S+)\s*$/m.exec(stdout)
      if (match) { clearTimeout(timer); resolvePromise({ child, url: match[1] }) }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`DSH Web exited before printing a login URL (exit ${code}). ${stderr.slice(-800)}`)) })
    child.once('error', error => { clearTimeout(timer); reject(error) })
  })
}

function egoScript({ url, screenshotPath, resultPath }) {
  return [
    `const url = ${JSON.stringify(url)};`,
    `const screenshotPath = ${JSON.stringify(screenshotPath)};`,
    `const resultPath = ${JSON.stringify(resultPath)};`,
    'const fs = await import("node:fs/promises");',
    'const task = await taskSpace("DSH superagent isolated Web UI smoke");',
    'const page = task.page("p1");',
    'const result = { ok: false, labels: [], title: null, error: null };',
    'try {',
    '  await page.goto(url, { timeout: 30000 });',
    '  await page.waitForLoadState("load");',
    '  await page.waitForSelector("loc=role:button[name=\'Superagent\']", { state: "visible", timeout: 15000 });',
    '  await page.click("loc=role:button[name=\'Superagent\']");',
    '  await new Promise(resolve => setTimeout(resolve, 1000));',
    '  try {',
    '    await page.waitForSelector("loc=role:button[name=\'关闭\']", { state: "visible", timeout: 2500 });',
    '    await page.click("loc=role:button[name=\'关闭\']");',
    '    await new Promise(resolve => setTimeout(resolve, 300));',
    '  } catch {}',
    '  const snapshot = await page.snapshot({ scope: "full_page" });',
    '  if (snapshot.includes(\'dialog "开始使用"\')) throw new Error("onboarding dialog is still blocking the Superagent panel");',
    '  result.labels = ' + JSON.stringify(REQUIRED_LABELS) + '.filter(label => snapshot.includes(label));',
    '  result.title = await page.title();',
    '  await page.screenshot({ path: screenshotPath, fullPage: true });',
    '  result.ok = ' + JSON.stringify(REQUIRED_LABELS) + '.every(label => result.labels.includes(label));',
    '} catch (error) { result.error = String(error?.message ?? error); }',
    'finally {',
    '  await fs.writeFile(resultPath, JSON.stringify(result));',
    '  try { await task.finish({ keep: [] }); } catch {}',
    '}',
  ].join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const env = process.env
  const sourceProfile = option('--profile-dir')
    || (env.DSH_PROFILE_DIR ? join(dirname(env.DSH_PROFILE_DIR), 'web') : join(homedir(), '.dsh', 'profiles', 'web'))
  if (!existsSync(sourceProfile)) throw new Error(`source DSH web profile not found: ${sourceProfile}`)
  if (!env.DSH_INSTALL_DIR || !env.DSH_NODE_EXECUTABLE) throw new Error('run this harness in the DSH environment (DSH_INSTALL_DIR / DSH_NODE_EXECUTABLE are unset)')
  const ego = env.EGO_BROWSER_BIN || 'ego-browser'
  if (spawnSync(ego, ['--version'], { encoding: 'utf8' }).status !== 0) throw new Error(`ego-browser is not available: ${ego}`)

  const temp = mkdtempSync(join(tmpdir(), 'dsh-superagent-e2e-'))
  const dshHome = join(temp, 'dsh-home')
  const profile = join(dshHome, 'profiles', 'web')
  const stateDir = join(temp, 'superagent-state')
  const outDir = option('--out-dir') || join(homedir(), '.dsh', 'state', 'superagent-prototype', 'e2e-artifacts')
  mkdirSync(outDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  let server
  try {
    cpSync(sourceProfile, profile, { recursive: true, verbatimSymlinks: true })
    const packagePath = join(profile, 'package.json')
    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'))
    packageJson.dsh ??= {}
    packageJson.dsh.profile ??= {}
    packageJson.dsh.profile.bundles ??= []
    if (!packageJson.dsh.profile.bundles.includes('dsh-superagent')) packageJson.dsh.profile.bundles.push('dsh-superagent')
    packageJson.dependencies ??= {}
    packageJson.dependencies['dsh-superagent'] = `link:${ROOT}`
    writeFileSync(packagePath, JSON.stringify(packageJson, null, 2) + '\n')
    const nodeModules = join(profile, 'node_modules')
    mkdirSync(nodeModules, { recursive: true })
    const pluginLink = join(nodeModules, 'dsh-superagent')
    if (!existsSync(pluginLink)) symlinkSync(ROOT, pluginLink, 'dir')
    const patchPath = join(profile, 'cordis.patch.yml')
    let patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '[]\n'
    if (!patch.includes('\n- id: dsh-superagent\n')) patch += `\n- id: dsh-superagent\n  config:\n    stateDir: ${stateDir}\n  disabled: false\n- id: dsh-superagent-github\n  disabled: true\n- id: dsh-superagent-feishu\n  disabled: true\n`
    writeFileSync(patchPath, patch)

    const started = await startServer({ dshHome, env: { ...env, DSH_PROFILE_DIR: profile } })
    server = started.child
    const resultPath = join(outDir, 'dsh-web-smoke-result.json')
    const screenshotPath = join(outDir, 'dsh-web-smoke.png')
    const script = egoScript({ url: started.url, screenshotPath, resultPath })
    const run = spawnSync(ego, ['nodejs'], { input: script, encoding: 'utf8', timeout: 90_000, env })
    if (run.status !== 0) throw new Error(`ego-browser smoke script failed (exit ${run.status}). ${(run.stderr || '').slice(-1000)}`)
    if (!existsSync(resultPath)) throw new Error('ego-browser smoke script did not write a result')
    const result = JSON.parse(readFileSync(resultPath, 'utf8'))
    if (!result.ok) throw new Error(`UI smoke failed: ${JSON.stringify(result)}`)
    console.log(`DSH Web UI smoke passed: ${result.labels.join(', ')} (title: ${result.title})`)
    console.log(`screenshot: ${screenshotPath}`)
    console.log('state: isolated temp DSH_HOME; live DSH state and credentials were not used')
  } finally {
    server?.kill('SIGTERM')
    if (server) await new Promise(resolvePromise => { const timer = setTimeout(resolvePromise, 2000); server.once('exit', () => { clearTimeout(timer); resolvePromise() }) })
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
