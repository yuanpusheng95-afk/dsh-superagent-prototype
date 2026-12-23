// Isolated DSH Web smoke for multiple projects in one DSH process. It uses the original signed DSH binary, a temporary
// DSH_HOME and profile, and two seeded project state directories; the live DSH profile and state are not touched.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, copyFileSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = process.env
const bin = join(env.DSH_INSTALL_DIR ?? '', 'lib', 'bin.js')
if (!env.DSH_NODE_EXECUTABLE || !env.DSH_INSTALL_DIR) throw new Error('run this script in the DSH environment (DSH_INSTALL_DIR / DSH_NODE_EXECUTABLE are unset)')
const seedDb = join(ROOT, 'deployments/superagent-prototype-coding-lane/ui-smoke-seed.sqlite')
if (!existsSync(seedDb)) throw new Error(`seed database not found: ${seedDb}`)
const sourceProfile = env.DSH_WEB_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'web')
if (!existsSync(sourceProfile)) throw new Error(`DSH web profile not found: ${sourceProfile}`)

const tmp = mkdtempSync(join(tmpdir(), 'dsh-multiproject-smoke-'))
const home = join(tmp, 'home')
const profile = join(home, 'profiles', 'web')
const stateA = join(tmp, 'state-coding')
const stateB = join(tmp, 'state-fixture')
let child
let stderr = ''
function check(condition, message) { if (!condition) throw new Error(message) }
function cookieFrom(response) { return (response.headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ') }
function renameFixtureTicket(dbPath, title) {
  const db = new DatabaseSync(dbPath)
  try {
    const row = db.prepare('SELECT rowid, value FROM ticket ORDER BY rowid LIMIT 1').get()
    if (!row) throw new Error('fixture seed has no ticket to rename')
    const ticket = JSON.parse(row.value)
    ticket.title = title
    db.prepare('UPDATE ticket SET value = ? WHERE rowid = ?').run(JSON.stringify(ticket), row.rowid)
  } finally { db.close() }
}
async function api(origin, cookie, path) {
  const response = await fetch(origin + path, { headers: { 'x-orchestrator-request': '1', ...(cookie ? { cookie } : {}) }, redirect: 'manual' })
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = undefined }
  return { response, text, body }
}
try {
  mkdirSync(join(home, 'profiles'), { recursive: true }); mkdirSync(stateA, { recursive: true }); mkdirSync(stateB, { recursive: true })
  cpSync(sourceProfile, profile, { recursive: true, verbatimSymlinks: true })
  copyFileSync(seedDb, join(stateA, 'orchestrator.sqlite')); copyFileSync(seedDb, join(stateB, 'orchestrator.sqlite'))
  renameFixtureTicket(join(stateB, 'orchestrator.sqlite'), 'Fixture project ticket')
  const packagePath = join(profile, 'package.json'); const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'))
  packageJson.dsh ??= {}; packageJson.dsh.profile ??= {}; packageJson.dsh.profile.bundles ??= []
  if (!packageJson.dsh.profile.bundles.includes('dsh-superagent')) packageJson.dsh.profile.bundles.push('dsh-superagent')
  packageJson.dependencies ??= {}; packageJson.dependencies['dsh-superagent'] = `link:${ROOT}`
  writeFileSync(packagePath, JSON.stringify(packageJson, null, 2) + '\n')
  const nodeModules = join(profile, 'node_modules'); mkdirSync(nodeModules, { recursive: true })
  const link = join(nodeModules, 'dsh-superagent'); if (!existsSync(link)) symlinkSync(ROOT, link, 'dir')
  const patchPath = join(profile, 'cordis.patch.yml')
  const patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '[]\n'
  writeFileSync(patchPath, patch + `\n- id: dsh-superagent\n  config:\n    stateDir: ${stateA}\n    globalWorkerQuota: 2\n    activeProject: coding\n    projects:\n      - id: coding\n        name: Coding\n        stateDir: ${stateA}\n        enabled: true\n      - id: fixture\n        name: Fixture project\n        stateDir: ${stateB}\n        enabled: true\n  disabled: false\n- id: dsh-superagent-github\n  disabled: true\n- id: dsh-superagent-feishu\n  disabled: true\n`)

  child = spawn(env.DSH_NODE_EXECUTABLE, [bin, '--profile', 'web', '--no-open', '--port', '0'], {
    env: { ...env, DSH_HOME: home, DSH_PROFILE_DIR: profile, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const url = await new Promise((resolveUrl, reject) => {
    const timer = setTimeout(() => reject(new Error(`DSH web did not start: ${stdout.slice(-500)} ${stderr.slice(-500)}`)), 30_000)
    child.stdout.on('data', chunk => { stdout += chunk; const match = /^dsh web: (https?:\/\/\S+)\s*$/m.exec(stdout); if (match) { clearTimeout(timer); resolveUrl(match[1]) } })
    child.on('exit', code => { if (!stdout) { clearTimeout(timer); reject(new Error(`DSH web exited ${code}: ${stderr.slice(-800)}`)) } })
  })
  const parsed = new URL(url); const origin = parsed.origin
  const auth = await fetch(url, { redirect: 'manual' }); const cookie = cookieFrom(auth)
  const rootProjects = await api(origin, cookie, '/orchestrator/api/projects')
  const rootState = await api(origin, cookie, '/orchestrator/api/state')
  const fixtureState = await api(origin, cookie, '/orchestrator/projects/fixture/api/state')
  const fixtureProjects = await api(origin, cookie, '/orchestrator/projects/fixture/api/projects')
  check(rootProjects.response.status === 200 && rootProjects.body?.current === 'coding', `root projects failed: ${rootProjects.response.status} ${rootProjects.text.slice(0, 300)}`)
  check(rootProjects.body.projects.some(project => project.id === 'coding' && project.current === true), 'coding is not current at root')
  check(rootProjects.body.projects.some(project => project.id === 'fixture' && project.current === false), 'fixture is missing from root directory')
  check(rootState.response.status === 200 && rootState.body?.setup?.machine?.stateDir === stateA, 'root state did not use state-coding')
  check(rootState.body?.setup?.problem == null, `root setup is not ready: ${JSON.stringify(rootState.body?.setup?.problem)}`)
  check(fixtureState.response.status === 200 && fixtureState.body?.setup?.machine?.stateDir === stateB, 'fixture state did not use state-fixture')
  check(fixtureState.body?.setup?.problem == null, `fixture setup is not ready: ${JSON.stringify(fixtureState.body?.setup?.problem)}`)
  check(fixtureProjects.response.status === 200 && fixtureProjects.body?.current === 'fixture', 'fixture projects current mismatch')
  check(fixtureProjects.body.projects.some(project => project.id === 'coding' && project.current === false), 'fixture directory did not mark coding non-current')

  const uiPath = join(tmp, 'multiproject-ui-result.json')
  const uiScript = `
const fs = await import("node:fs/promises");
const resultPath = ${JSON.stringify(uiPath)};
const task = await taskSpace(${JSON.stringify(`DSH multi-project switcher smoke ${Date.now()}`)});
const page = task.page("p1");
const result = { ok: false, error: null, initial: null, after: null, afterPresent: null };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const closeOnboarding = async (timeout) => {
  try { await page.waitForSelector("loc=role:button[name='关闭']", { state: "visible", timeout }); await page.click("loc=role:button[name='关闭']"); await wait(250); } catch {}
};
const openSuperagent = async () => {
  await page.waitForSelector("loc=role:button[name='Superagent']", { state: "visible", timeout: 15000 });
  await page.click("loc=role:button[name='Superagent']");
  await wait(1000);
  await closeOnboarding(1200);
};
const fields = async () => await page.evaluate(() => [...document.querySelectorAll("select")].map(s => ({
  label: s.getAttribute("aria-label"), value: s.value, options: [...s.options].map(o => ({ value: o.value, label: o.textContent })),
})));
try {
  await page.goto(${JSON.stringify(url)}, { timeout: 30000 });
  await page.waitForLoadState("load");
  await wait(700);
  await closeOnboarding(2500);
  await openSuperagent();
  const debugSnapshot = await page.snapshot({ scope: "full_page" });
  result.debug = { title: await page.title(), url: await page.url(), length: debugSnapshot.length,
    lines: debugSnapshot.split("\\n").filter(line => /Superagent|项目|简报|开始|关闭|主机|Clarify|Fixture|工作|加载|载入/.test(line)).slice(0, 40) };
  const initial = await fields();
  result.initial = initial;
  const switcher = initial.find(field => field.label === "项目");
  if (!switcher) throw new Error("project switcher not found: " + JSON.stringify(initial));
  if (JSON.stringify(switcher.options.map(option => option.value)) !== JSON.stringify(["coding", "fixture"])) throw new Error("unexpected project options: " + JSON.stringify(switcher.options));
  if (switcher.value !== "coding") throw new Error("expected coding current, got " + switcher.value);
  await page.selectOption('select[aria-label="项目"]', "fixture");
  await wait(1800);
  await closeOnboarding(5000);
  try { await openSuperagent(); } catch {}
  await closeOnboarding(2000);
  try { await page.click('loc=role:button[name="工作"]'); await wait(900); } catch {}
  await page.evaluate((title) => {
    const button = [...document.querySelectorAll("button")].find(item => item.textContent && item.textContent.includes(title));
    if (!button) throw new Error("fixture ticket row not found");
    button.click();
  }, "Fixture project ticket");
  await wait(1000);
  const after = await fields();
  result.after = { fields: after, stored: await page.evaluate(() => localStorage.getItem("dsh-superagent.project")), title: await page.title() };
  const afterSnapshot = await page.snapshot({ scope: "full_page" });
  result.afterDebug = { length: afterSnapshot.length, lines: afterSnapshot.split("\\n").filter(line => /Superagent|项目|简报|开始|关闭|主机|Clarify|Fixture|工作|加载|载入/.test(line)).slice(0, 40) };
  const afterLines = afterSnapshot.split("\\n");
  const dialogAt = afterLines.findIndex(line => line.includes('dialog "开始使用"'));
  if (dialogAt >= 0) result.afterDialog = afterLines.slice(dialogAt, dialogAt + 30);
  const afterSwitcher = after.find(field => field.label === "项目");
  result.afterPresent = { ticket: afterSnapshot.includes("Fixture project ticket"), oldTicket: afterSnapshot.includes("Clarify recent releases zh-CN label"), acceptance: afterSnapshot.includes("主机验收证据"), review: afterSnapshot.includes("总管审查"), fixture: afterSnapshot.includes("Fixture project") };
  result.ok = afterSwitcher?.value === "fixture" && result.after.stored === "fixture" && result.afterPresent.ticket;
} catch (error) { result.error = String(error?.message ?? error); }
finally { await fs.writeFile(resultPath, JSON.stringify(result)); try { await task.finish({ keep: [] }); } catch {} }
`
  const run = spawnSync('ego-browser', ['nodejs'], { input: uiScript, encoding: 'utf8', timeout: 120_000, env })
  if (run.status !== 0) throw new Error(`ego-browser multi-project UI smoke failed (exit ${run.status}): ${(run.stderr || '').slice(-1000)}`)
  const ui = JSON.parse(readFileSync(uiPath, 'utf8'))
  check(ui.ok === true, `multi-project project switcher UI smoke failed: ${JSON.stringify(ui).slice(0, 7000)}`)
  console.log(JSON.stringify({ ok: true, isolatedDshHome: true, liveStateUsed: false, projects: rootProjects.body, stateDirs: { root: rootState.body.setup.machine.stateDir, fixture: fixtureState.body.setup.machine.stateDir }, globalWorkerQuota: 2, ui: { ok: ui.ok, before: ui.initial, after: ui.after, afterPresent: ui.afterPresent } }, null, 2))
} finally {
  if (child) { child.kill('SIGTERM'); await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve) }) }
  rmSync(tmp, { recursive: true, force: true })
}
