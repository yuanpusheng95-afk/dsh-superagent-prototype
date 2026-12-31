import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { ProjectPackSchema, installProjectPack, loadProjectPack, readProjectPack, runProjectRecipe, writeProjectPack,
  type ProjectPack } from '../src/app/project-pack.ts'

const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
function fakeSubprocess(handler: (spec: { argv: string[]; cwd: string; env?: Record<string, string> }) => { exitCode: number; stdout?: string; stderr?: string }) {
  const calls: { argv: string[]; cwd: string; env?: Record<string, string> }[] = []
  const subprocess = {
    spawn: (spec: { argv: string[]; cwd: string; env?: Record<string, string> }) => {
      calls.push(spec)
      const response = handler(spec)
      return { done: Promise.resolve({ exitCode: response.exitCode, signal: null }),
        collected: { stdout: reader(response.stdout ?? ''), stderr: reader(response.stderr ?? '') } }
    },
  } as unknown as SubprocessRuntime
  return { subprocess, calls }
}

const genericPack = (): ProjectPack => ({
  version: 1,
  id: 'acme-web',
  name: 'Acme Web',
  repository: { provider: 'github', slug: 'acme/widgets', baseBranch: 'trunk' },
  verification: {
    version: 1, profile: 'acme-web',
    layers: [{
      id: 'browser-smoke', name: 'Browser smoke', kind: 'browser-e2e', phases: ['ready'],
      anyChangedPaths: ['client/**'], recipe: 'ui-smoke', required: true, status: 'active', evidence: ['screenshots'],
    }],
  },
  recipes: {
    'ui-smoke': {
      kind: 'command', command: 'node', args: ['smoke.mjs', '--head', '{head}', '--out', '{outDir}/result.json'],
      cwd: '{workspace}', resultPath: '{outDir}/result.json', resultFormat: 'generic', runner: 'fake-browser', timeoutSeconds: 240,
    },
  },
})

it('validates host-owned project packs and requires recipes for active browser layers', () => {
  const parsed = ProjectPackSchema.parse(genericPack())
  expect(parsed.repository).toEqual({ provider: 'github', slug: 'acme/widgets', baseBranch: 'trunk' })
  expect(parsed.recipes['ui-smoke']?.command).toBe('node')
  expect(() => ProjectPackSchema.parse({ ...genericPack(), recipes: {} })).toThrow(/unknown recipe/)
  expect(() => ProjectPackSchema.parse({ ...genericPack(), repository: undefined })).toThrow()
})

it('installs a project pack directory into the host state and reloads it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-pack-'))
  try {
    const source = join(dir, 'source')
    mkdirSync(join(source, 'scripts'), { recursive: true })
    writeFileSync(join(source, 'pack.json'), JSON.stringify(genericPack()))
    writeFileSync(join(source, 'scripts', 'smoke.mjs'), '// host-owned smoke\n')
    const stateDir = join(dir, 'state')
    const installed = installProjectPack(source, stateDir)
    expect(installed.pack.id).toBe('acme-web')
    expect(existsSync(join(stateDir, 'project-pack', 'pack.json'))).toBe(true)
    expect(existsSync(join(stateDir, 'project-pack', 'scripts', 'smoke.mjs'))).toBe(true)
    expect(loadProjectPack(stateDir)).toEqual(installed.pack)
    expect(readProjectPack(installed.packPath).repository.baseBranch).toBe('trunk')
    expect(loadProjectPack(join(dir, 'unconfigured'))).toBeUndefined()
    writeProjectPack(stateDir, { ...installed.pack, name: 'Updated' })
    expect(loadProjectPack(stateDir)?.name).toBe('Updated')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('runs a generic head-bound recipe and rejects stale or missing recipe results', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-recipe-'))
  try {
    let mode: 'pass' | 'wrong-head' | 'missing' = 'pass'
    const { subprocess, calls } = fakeSubprocess(spec => {
      if (mode === 'missing') return { exitCode: 1, stderr: 'smoke crashed' }
      const out = spec.argv[spec.argv.indexOf('--out') + 1]!
      writeFileSync(out, JSON.stringify({ ok: true, head: mode === 'pass' ? head : 'c'.repeat(40),
        summary: 'Browser smoke passed', screenshots: ['shot.png'], runner: 'chrome' }))
      return { exitCode: 0 }
    })
    const recipe = genericPack().recipes['ui-smoke']!
    const input = { recipeId: 'ui-smoke', head, base, changedPaths: ['client/src/App.vue'], workspace: join(dir, 'workspace'),
      packDir: join(dir, 'pack'), outDir: join(dir, 'out'), subprocess }
    const passed = await runProjectRecipe(input, recipe)
    expect(passed).toMatchObject({ ok: true, ran: true, runner: 'fake-browser', summary: 'Browser smoke passed',
      screenshots: ['shot.png'] })
    expect(calls[0]).toMatchObject({ cwd: input.workspace, argv: ['node', 'smoke.mjs', '--head', head, '--out', join(dir, 'out', 'result.json')] })
    mode = 'wrong-head'
    expect(await runProjectRecipe(input, recipe)).toMatchObject({ ok: false, ran: true, error: expect.stringContaining('does not match') })
    mode = 'missing'
    expect(await runProjectRecipe(input, recipe)).toMatchObject({ ok: false, ran: false, error: expect.stringContaining('smoke crashed') })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('preserves the historical DSH web smoke result format through a host recipe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-dsh-recipe-'))
  try {
    const { subprocess } = fakeSubprocess(spec => {
      const out = spec.argv[spec.argv.indexOf('--out') + 1]!
      writeFileSync(out, JSON.stringify({ ok: true, labels: ['工作'], tabs: [{ label: '工作', ok: true }],
        evidence: { head, expectedHead: head, screenshots: ['work.png'], runner: 'ego-browser' } }))
      return { exitCode: 0 }
    })
    const recipe = { ...genericPack().recipes['ui-smoke']!, resultFormat: 'dsh-web-smoke' as const, runner: 'dsh-smoke' }
    const result = await runProjectRecipe({ recipeId: 'ui-smoke', head, base, changedPaths: [], workspace: dir,
      packDir: dir, outDir: join(dir, 'out'), subprocess }, recipe)
    expect(result).toMatchObject({ ok: true, ran: true, runner: 'ego-browser', screenshots: ['work.png'] })
    expect(result.summary).toContain('screens: 工作')
    expect(result.summary).toContain('flows: 工作✓')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
