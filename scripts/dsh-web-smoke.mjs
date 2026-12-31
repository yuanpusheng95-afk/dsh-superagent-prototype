#!/usr/bin/env node
// Isolated DSH Web UI smoke for the Coding lane. It clones the local web profile into a temp DSH_HOME, adds this
// checkout's dsh-superagent bundle, starts a private DSH Web process, and drives the authenticated UI with ego-browser.
// It never uses the live DSH state or owner credentials, and it never approves/merges anything.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { selectVerificationLayers, VerificationPlanSchema } from '../src/verification/plan.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REQUIRED_LABELS = ['简报', '工作', '来源', '标准与复盘']
const TAB_CHECKS = [
  { label: '工作', slug: 'work', markers: ['每件被授权的工作都有一个 Ticket', '还没有 Ticket'] },
  { label: '来源', slug: 'sources', markers: ['没有已配置的来源。', '来源设置'] },
  { label: '标准与复盘', slug: 'standards', markers: ['现在没有待决定的候选。', '环境包还是空的。'] },
]

/** Pick a deterministic seeded ticket and active pack markers from a prepared state DB. */
function seedInfo(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const get = key => { const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key); return row ? JSON.parse(row.value) : undefined }
    const revision = Number(get('environment:pack-revision'))
    const pack = get(`environment:pack-version:${revision}`)
    if (!pack) throw new Error(`seed DB has no active Environment Pack (revision ${revision})`)
    const gateIds = pack.gates.map(gate => gate.id)
    const ruleIds = pack.rules.map(rule => rule.id)
    const tickets = db.prepare('SELECT value FROM ticket').all().map(row => JSON.parse(row.value))
      .filter(ticket => ticket.ended?.outcome === 'merged').sort((a, b) => String(b.ended.at).localeCompare(String(a.ended.at)))
    for (const ticket of tickets) {
      const reviews = get(`review-record:${ticket.id}`) ?? []
      if (!reviews.some(review => review.verdict === 'approve')) continue
      const acceptances = get(`environment:acceptance:${ticket.id}`) ?? []
      const verified = acceptances.find(item => item.status === 'verified' && gateIds.every(gateId => item.gates?.some(gate => gate.gateId === gateId && gate.status === 'passed')))
      if (verified) return { title: ticket.title, gateIds, ruleIds, packRevision: revision }
    }
    throw new Error('seed DB has no merged ticket with an approved review and verified acceptance covering the active pack')
  } finally { db.close() }
}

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

export function uiSmokeTaskName(pid = process.pid, now = Date.now()) {
  return `DSH superagent isolated Web UI smoke ${pid}-${now}`
}

function egoScript({ url, outDir, resultPath, seed, taskName }) {
  return [
    `const url = ${JSON.stringify(url)};`,
    `const outDir = ${JSON.stringify(outDir)};`,
    `const resultPath = ${JSON.stringify(resultPath)};`,
    `const seed = ${JSON.stringify(seed)};`,
    'const fs = await import("node:fs/promises");',
    'const path = await import("node:path");',
    `const task = await taskSpace(${JSON.stringify(taskName)});`,
    'const page = (await task.pages())[0] ?? (await task.newPage());',
    'const result = { ok: false, labels: [], tabs: [], title: null, error: null, diagnostics: { consoleErrors: [], pageErrors: [], networkErrors: [], failedRequests: [] } };',
    'const wait = ms => new Promise(resolve => setTimeout(resolve, ms));',
    'const collectDiagnostics = async () => {',
    '  let events = [];',
    '  try { events = await page.events(); } catch { return; }',
    '  for (const event of events) {',
    '    const method = event?.method ?? "";',
    '    const params = event?.params ?? {};',
    '    if (method === "Runtime.consoleAPICalled" && params.type === "error") result.diagnostics.consoleErrors.push((params.args ?? []).map(a => a.value ?? a.description ?? "").join(" ") || "console.error");',
    '    if (method === "Log.entryAdded" && params.entry?.level === "error") result.diagnostics.consoleErrors.push(params.entry.text ?? "log error");',
    '    if (method === "Runtime.exceptionThrown") { const d = params.exceptionDetails ?? {}; result.diagnostics.pageErrors.push(d.exception?.description ?? d.text ?? "page exception"); }',
    '    if (method === "Network.responseReceived" && params.response?.status >= 400) result.diagnostics.networkErrors.push(`${params.response.status} ${params.response.url}`);',
    '    if (method === "Network.loadingFailed" && !params.canceled) result.diagnostics.failedRequests.push(params.errorText ?? "loading failed");',
    '  }',
    '};',
    'const closeOnboarding = async (timeout) => {',
    '  try { await page.waitForSelector("loc=role:button[name=\'关闭\']", { state: "visible", timeout }); await page.click("loc=role:button[name=\'关闭\']"); await wait(300); } catch {}',
    '};',
    'try {',
    '  try { await page.cdp("egoAutomated.disable"); } catch {}',
    '  await page.cdp("Runtime.enable");',
    '  await page.cdp("Network.enable");',
    '  try { await page.cdp("Log.enable"); } catch {}',
    '  await page.goto(url, { timeout: 30000 });',
    '  await page.waitForLoadState("load");',
    '  await page.waitForSelector("loc=role:button[name=\'Superagent\']", { state: "visible", timeout: 15000 });',
    '  await wait(700);',
    '  await closeOnboarding(2500);',
    '  await page.click("loc=role:button[name=\'Superagent\']");',
    '  await wait(900);',
    '  await closeOnboarding(1500);',
    '  await page.waitForSelector("loc=role:button[name=\'简报\']", { state: "visible", timeout: 10000 });',
    '  const briefingClicked = await page.evaluate(() => { const button = [...document.querySelectorAll("button")].find(item => (item.textContent || "").trim() === "简报"); if (!button) return false; button.click(); return true; });',
    '  if (!briefingClicked) throw new Error("Briefing tab button not found");',
    '  await page.waitForFunction(() => document.body.innerText.includes("过去 24 小时"), undefined, { timeout: 10000 }).catch(() => {});',
    '  const snapshot = await page.snapshot({ scope: "full_page" });',
    '  if (snapshot.includes(\'dialog "开始使用"\')) throw new Error("onboarding dialog is still blocking the Superagent panel");',
    '  result.labels = ' + JSON.stringify(REQUIRED_LABELS) + '.filter(label => snapshot.includes(label));',
    '  result.title = await page.title();',
    '  const overviewMarkers = ["过去 24 小时", "Superagent 接收了"];',
    '  const overview = { label: "简报", slug: "briefing", expected: overviewMarkers, present: overviewMarkers.filter(marker => snapshot.includes(marker)) };',
    '  overview.ok = overview.present.length === overviewMarkers.length;',
    '  result.tabs.push(overview);',
    '  await page.screenshot({ path: path.join(outDir, "dsh-web-smoke-briefing.png"), fullPage: true });',
    '  await fs.writeFile(path.join(outDir, "dsh-web-smoke-briefing.txt"), snapshot);',
    '  await collectDiagnostics();',
    '  const checks = seed ? [',
    '    { label: "工作", slug: "work", markers: [seed.title, "PR 已合并"] },',
    '    { label: "来源", slug: "sources", markers: ["来源设置", "github"] },',
    '    { label: "标准与复盘", slug: "standards", markers: [`正在保护 MAIN · R${seed.packRevision}`, ...seed.ruleIds] },',
    '  ] : ' + JSON.stringify(TAB_CHECKS) + ';',
    '  for (const check of checks) {',
    '    await page.click(`loc=role:button[name="${check.label}"]`);',
    '    await wait(300);',
    '    await page.waitForFunction((marker) => document.body.innerText.includes(marker), check.markers[0], { timeout: 5000 }).catch(() => {});',
    '    const tabSnapshot = await page.snapshot({ scope: "full_page" });',
    '    const present = check.markers.filter(marker => tabSnapshot.includes(marker));',
    '    result.tabs.push({ label: check.label, slug: check.slug, expected: check.markers, present, ok: present.length === check.markers.length });',
    '    await page.screenshot({ path: path.join(outDir, `dsh-web-smoke-${check.slug}.png`), fullPage: true });',
    '    await fs.writeFile(path.join(outDir, `dsh-web-smoke-${check.slug}.txt`), tabSnapshot);',
    '    if (seed && check.slug === "work") {',
    '      const clicked = await page.evaluate((title) => { const button = [...document.querySelectorAll("button")].find(item => item.textContent && item.textContent.includes(title)); if (!button) return false; button.click(); return true; }, seed.title);',
    '      if (!clicked) throw new Error(`ticket row not found for ${seed.title}`);',
    '      await wait(300);',
    '      await page.waitForFunction(() => document.body.innerText.includes("主机验收证据"), undefined, { timeout: 10000 }).catch(() => {});',
    '      const detail = await page.snapshot({ scope: "full_page" });',
    '      const detailExpected = ["主机验收证据", "总管审查", ...seed.gateIds];',
    '      const detailPresent = detailExpected.filter(marker => detail.includes(marker));',
    '      result.tabs.push({ label: "Ticket 详情", slug: "ticket", expected: detailExpected, present: detailPresent, ok: detailPresent.length === detailExpected.length });',
    '      await page.screenshot({ path: path.join(outDir, "dsh-web-smoke-ticket.png"), fullPage: true });',
    '      await fs.writeFile(path.join(outDir, "dsh-web-smoke-ticket.txt"), detail);',
    '    }',
    '  }',
    '  await collectDiagnostics();',
    '  const diagnosticsClean = Object.values(result.diagnostics).every(items => items.length === 0);',
    '  result.ok = ' + JSON.stringify(REQUIRED_LABELS) + '.every(label => result.labels.includes(label)) && result.tabs.every(tab => tab.ok) && diagnosticsClean;',
    '} catch (error) { try { await collectDiagnostics(); } catch {} result.error = String(error?.message ?? error); }',
    'finally {',
    '  await fs.writeFile(resultPath, JSON.stringify(result));',
    '  try { await task.finish({ keep: [] }); } catch {}',
    '}',
  ].join('\n')
}

/** Root umbrella bundle plus every component dependency it inserts, resolved from this checkout's installed packages. */
export function isolatedProfileBundles(root) {
  const rootPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const componentNames = Object.keys(rootPackage.dependencies ?? {}).filter(name => name.startsWith('dsh-superagent-'))
  return { 'dsh-superagent': root,
    ...Object.fromEntries(componentNames.map(name => [name, join(root, 'node_modules', name)])) }
}

async function main() {
  const args = process.argv.slice(2)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const env = process.env
  const git = gitArgs => spawnSync('git', ['-C', ROOT, ...gitArgs], { encoding: 'utf8' })
  const head = git(['rev-parse', 'HEAD']).stdout.trim()
  const expectedHead = option('--expected-head')
  if (expectedHead && expectedHead !== head) throw new Error(`checked-out head ${head} does not match --expected-head ${expectedHead}`)
  const dirty = git(['status', '--porcelain', '--untracked-files=normal']).stdout.split('\n').map(line => line.trim()).filter(Boolean)
  if (expectedHead && dirty.length) throw new Error(`worktree is dirty; commit/stash before binding evidence to ${expectedHead}: ${dirty.slice(0, 5).join(', ')}`)
  const planPath = option('--plan') || join(ROOT, 'deployments', 'superagent-prototype-coding-lane', 'verification-plan.json')
  const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')))
  const phase = option('--phase') || 'ready'
  const base = option('--base')
  let changedPaths = (option('--changed-paths') || '').split(',').map(path => path.trim()).filter(Boolean)
  if (base) {
    if (git(['rev-parse', '--verify', `${base}^{commit}`]).status !== 0) throw new Error(`--base is not a commit in this checkout: ${base}`)
    const diff = git(['diff', '--name-only', `${base}...HEAD`])
    if (diff.status !== 0) throw new Error(`could not diff base ${base}: ${diff.stderr}`)
    changedPaths = diff.stdout.split('\n').map(path => path.trim()).filter(Boolean)
  }
  const selectedLayers = selectVerificationLayers(plan, { phase, changedPaths }).map(layer => ({ id: layer.id, kind: layer.kind, status: layer.status, required: layer.required }))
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
  const seedDb = option('--seed-db')
  let seed
  if (seedDb) {
    if (!existsSync(seedDb)) throw new Error(`seed database not found: ${seedDb}`)
    // Never open the source fixture in place: SQLite may create WAL sidecars next to it. Inspect and run a temp copy.
    const seedCopy = join(stateDir, 'seed.sqlite')
    copyFileSync(seedDb, seedCopy)
    seed = seedInfo(seedCopy)
    copyFileSync(seedCopy, join(stateDir, 'orchestrator.sqlite'))
  }
  let server
  try {
    cpSync(sourceProfile, profile, { recursive: true, verbatimSymlinks: true })
    const packagePath = join(profile, 'package.json')
    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'))
    packageJson.dsh ??= {}
    packageJson.dsh.profile ??= {}
    packageJson.dsh.profile.bundles ??= []
    // The umbrella bundle inserts the component packages; link every root dependency in the isolated profile too,
    // because the Loader resolves those component rows by package name from the profile's node_modules.
    const bundles = isolatedProfileBundles(ROOT)
    packageJson.dependencies ??= {}
    for (const [name, dir] of Object.entries(bundles)) {
      packageJson.dependencies[name] = `link:${dir}`
    }
    if (!packageJson.dsh.profile.bundles.includes('dsh-superagent')) packageJson.dsh.profile.bundles.push('dsh-superagent')
    writeFileSync(packagePath, JSON.stringify(packageJson, null, 2) + '\n')
    const nodeModules = join(profile, 'node_modules')
    mkdirSync(nodeModules, { recursive: true })
    for (const [name, dir] of Object.entries(bundles)) {
      const pluginLink = join(nodeModules, name)
      if (!existsSync(pluginLink)) symlinkSync(dir, pluginLink, 'dir')
    }
    const patchPath = join(profile, 'cordis.patch.yml')
    let patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '[]\n'
    if (!patch.includes('\n- id: dsh-superagent\n')) patch += `\n- id: dsh-superagent\n  config:\n    stateDir: ${stateDir}\n  disabled: false\n- id: dsh-superagent-github\n  disabled: true\n- id: dsh-superagent-feishu\n  disabled: true\n- id: dsh-superagent-codeup\n  disabled: true\n`
    writeFileSync(patchPath, patch)

    const started = await startServer({ dshHome, env: { ...env, DSH_PROFILE_DIR: profile } })
    server = started.child
    const resultPath = join(outDir, 'dsh-web-smoke-result.json')
    const startedAt = new Date().toISOString()
    const script = egoScript({ url: started.url, outDir, resultPath, seed, taskName: uiSmokeTaskName() })
    const run = spawnSync(ego, ['nodejs'], { input: script, encoding: 'utf8', timeout: 90_000, env })
    if (run.status !== 0) throw new Error(`ego-browser smoke script failed (exit ${run.status}). ${(run.stderr || '').slice(-1000)}`)
    if (!existsSync(resultPath)) throw new Error('ego-browser smoke script did not write a result')
    const result = JSON.parse(readFileSync(resultPath, 'utf8'))
    const commit = spawnSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
    const screenshots = ['briefing', ...TAB_CHECKS.map(tab => tab.slug)].map(slug => join(outDir, `dsh-web-smoke-${slug}.png`)).filter(path => existsSync(path))
    if (seed) screenshots.push(join(outDir, 'dsh-web-smoke-ticket.png'))
    const snapshots = ['briefing', ...TAB_CHECKS.map(tab => tab.slug)].map(slug => join(outDir, `dsh-web-smoke-${slug}.txt`)).filter(path => existsSync(path))
    if (seed) snapshots.push(join(outDir, 'dsh-web-smoke-ticket.txt'))
    result.evidence = { gate: 'web-ui-smoke', runner: 'ego-browser', startedAt, finishedAt: new Date().toISOString(), commit,
      isolatedDshHome: true, liveStateUsed: false, seeded: Boolean(seedDb), seed, screenshots, snapshots, expectedLabels: REQUIRED_LABELS }
    result.evidence.head = head
    result.evidence.expectedHead = expectedHead ?? null
    result.evidence.worktreeDirty = dirty
    result.evidence.verificationPlan = { profile: plan.profile, phase, changedPaths, selectedLayers }
    writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n')
    if (!result.ok) throw new Error(`UI smoke failed: ${JSON.stringify(result)}`)
    console.log(`DSH Web UI smoke passed: ${result.labels.join(', ')}; tabs ${result.tabs.map(tab => `${tab.label}${tab.ok ? '✓' : '✗'}`).join(', ')} (title: ${result.title})`)
    console.log(`evidence: ${resultPath}`)
    console.log(`screenshots: ${screenshots.join(', ')}`)
    console.log(`head: ${head}; plan phase ${phase}; selected: ${selectedLayers.map(layer => `${layer.id}${layer.status === 'planned' ? ' (planned)' : ''}`).join(', ') || 'none'}`)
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
