import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { writeProjectPack, type ProjectPack } from '../src/app/project-pack.ts'
import { desktopSmokeRequired, inspectTesterChangeSet, runTesterUiSmoke, webUiSmokeRequired } from '../src/app/tester-ui.ts'
import { VerificationPlanSchema } from '../src/verification/plan.ts'
import { isolatedProfileBundles, uiSmokeTaskName } from '../scripts/dsh-web-smoke.mjs'

const plan = VerificationPlanSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'deployments',
  'superagent-prototype-coding-lane', 'verification-plan.json'), 'utf8')))

it('requires the real browser layer for client UI changes and skips docs or server-only changes', () => {
  expect(webUiSmokeRequired(plan, ['packages/dsh-superagent-client/src/duty.tsx'])).toBe(true)
  expect(webUiSmokeRequired(plan, ['src/app/http.ts'])).toBe(true)
  expect(webUiSmokeRequired(plan, ['docs/007-architecture.md'])).toBe(false)
  expect(webUiSmokeRequired(plan, ['src/app/runtime.ts'])).toBe(false)
  expect(webUiSmokeRequired(plan, [])).toBe(false)
})

it('selects the Computer Use desktop layer at release only for desktop/Electron integration changes, not broad paths', () => {
  for (const path of ['package.json', 'cordis.patch.yml', 'src/app/runtime.ts', 'src/app/sessions.ts']) {
    expect(desktopSmokeRequired(plan, [path]), path).toBe(false)
  }
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/package.json'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/index.tsx'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/app.tsx'])).toBe(true)
  expect(desktopSmokeRequired(plan, ['packages/dsh-superagent-client/src/duty.tsx'])).toBe(false)
  expect(desktopSmokeRequired(plan, ['src/app/http.ts'])).toBe(false)
  expect(desktopSmokeRequired(plan, ['docs/007-architecture.md'])).toBe(false)
  expect(desktopSmokeRequired(plan, [])).toBe(false)
})

it('links the umbrella bundle and every packaged component into the isolated Web profile', () => {
  const root = join(import.meta.dirname, '..')
  const bundles = isolatedProfileBundles(root)
  expect(Object.keys(bundles)).toEqual(expect.arrayContaining(['dsh-superagent', 'dsh-superagent-client', 'dsh-superagent-tester',
    'dsh-superagent-review', 'dsh-superagent-merge', 'dsh-superagent-nightly']))
  for (const [name, path] of Object.entries(bundles)) expect(existsSync(path), name).toBe(true)
})

it('gives every isolated UI smoke run its own ego-browser task space', () => {
  expect(uiSmokeTaskName(100, 1)).toBe('DSH superagent isolated Web UI smoke 100-1')
  expect(uiSmokeTaskName(100, 2)).not.toBe(uiSmokeTaskName(100, 1))
})

it('reuses or creates a managed ego browser page instead of assuming task.page("p1") exists', () => {
  const script = readFileSync(join(import.meta.dirname, '..', 'scripts', 'dsh-web-smoke.mjs'), 'utf8')
  expect(script).toContain('(await task.pages())[0] ?? (await task.newPage())')
  expect(script).not.toContain('const page = task.page("p1");')
})

it('selects any active browser-e2e layer from a generic project pack, without relying on the DSH layer id', () => {
  const genericPlan = VerificationPlanSchema.parse({
    version: 1, profile: 'acme-web',
    layers: [{ id: 'browser-smoke', name: 'Browser smoke', kind: 'browser-e2e', phases: ['ready'],
      anyChangedPaths: ['client/**'], recipe: 'ui-smoke', required: true, status: 'active', evidence: ['screenshots'] }],
  })
  expect(webUiSmokeRequired(genericPlan, ['client/src/App.vue'])).toBe(true)
  expect(webUiSmokeRequired(genericPlan, ['README.md'])).toBe(false)
})

it('runs a host project-pack browser recipe without any DSH verification plan or smoke files in the target checkout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tester-project-pack-'))
  try {
    const stateDir = join(dir, 'state')
    const workspace = join(dir, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const head = 'a'.repeat(40), base = 'b'.repeat(40)
    const pack: ProjectPack = {
      version: 1, id: 'acme-web', name: 'Acme Web',
      repository: { provider: 'github', slug: 'acme/widgets', baseBranch: 'trunk' },
      verification: { version: 1, profile: 'acme-web', layers: [{ id: 'browser-smoke', name: 'Browser smoke',
        kind: 'browser-e2e', phases: ['ready'], anyChangedPaths: ['client/**'], recipe: 'ui-smoke',
        required: true, status: 'active', evidence: ['screenshots'] }] },
      recipes: { 'ui-smoke': { kind: 'command', command: 'node',
        args: ['smoke.mjs', '--head', '{head}', '--out', '{outDir}/result.json'], cwd: '{workspace}',
        resultPath: '{outDir}/result.json', resultFormat: 'generic', runner: 'playwright-script', timeoutSeconds: 240 } },
    }
    writeProjectPack(stateDir, pack)
    const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
    const calls: string[][] = []
    const subprocess = {
      spawn: (spec: { argv: string[] }) => {
        calls.push([...spec.argv])
        if (spec.argv[0] === 'git') {
          const output = spec.argv.includes('rev-parse') ? `${head}\n`
            : spec.argv.includes('merge-base') ? `${base}\n` : 'client/src/App.vue\n'
          return { done: Promise.resolve({ exitCode: 0, signal: null }),
            collected: { stdout: reader(output), stderr: reader('') } }
        }
        const out = spec.argv[spec.argv.indexOf('--out') + 1]!
        writeFileSync(out, JSON.stringify({ ok: true, head, summary: 'Project browser smoke passed',
          screenshots: ['client.png'], runner: 'playwright-script' }))
        return { done: Promise.resolve({ exitCode: 0, signal: null }),
          collected: { stdout: reader(''), stderr: reader('') } }
      },
    } as unknown as SubprocessRuntime
    const change = await inspectTesterChangeSet({ directory: workspace, head, stateDir, subprocess })
    expect(calls.some(argv => argv.includes('merge-base') && argv.includes('origin/trunk'))).toBe(true)
    expect(change).toMatchObject({ ok: true, base, changedPaths: ['client/src/App.vue'], uiRequired: true,
      projectPack: { id: 'acme-web' } })
    const evidence = await runTesterUiSmoke({ ticketId: 'ticket-1', directory: workspace, head, stateDir, subprocess, changeSet: change })
    expect(evidence).toMatchObject({ required: true, ran: true, ok: true, head, base, runner: 'playwright-script',
      screenshots: ['client.png'], summary: 'Project browser smoke passed' })
    expect(calls.some(argv => argv[0] === 'node' && argv[1] === 'smoke.mjs')).toBe(true)
    const skipped = await runTesterUiSmoke({ ticketId: 'ticket-1', directory: workspace, head, stateDir, subprocess,
      changeSet: { ...change, changedPaths: ['README.md'] } })
    expect(skipped).toMatchObject({ required: false, ran: false, ok: true,
      summary: 'No browser-e2e layer is selected by the project verification plan for this change set' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
