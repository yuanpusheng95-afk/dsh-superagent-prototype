/** Host-owned project configuration: repository identity, verification plan, and executable acceptance recipes. */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { captureAsWorker } from '../infra/environment.ts'
import { VerificationPlanSchema } from '../verification/plan.ts'

const Identifier = (label: string) => z.string().trim().min(1).max(64)
  .regex(/^[a-z][a-z0-9-]*$/, `${label} must use lowercase letters, digits and hyphens, starting with a letter`)
const Branch = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._/-]+$/, 'baseBranch must be a branch name without origin/')

export const RecipeSchema = z.object({
  kind: z.literal('command'),
  description: z.string().trim().max(1000).optional(),
  /** Executable name or absolute path; recipes run as the worker user without a shell. */
  command: z.string().trim().min(1).max(2000),
  args: z.array(z.string().max(4000)).max(100).default([]),
  /** Defaults to {workspace}; relative paths resolve against the host project-pack directory. */
  cwd: z.string().trim().min(1).max(2000).default('{workspace}'),
  /** Relative paths resolve against the host project-pack directory. The file is removed before each run. */
  resultPath: z.string().trim().min(1).max(2000).default('{outDir}/result.json'),
  /** `dsh-web-smoke` understands the historical DSH smoke result shape; `generic` uses the project result schema. */
  resultFormat: z.enum(['generic', 'dsh-web-smoke']).default('generic'),
  runner: z.string().trim().min(1).max(120).optional(),
  timeoutSeconds: z.number().int().min(1).max(1800).default(240),
}).strict()
export type Recipe = z.infer<typeof RecipeSchema>

export const ProjectPackSchema = z.object({
  version: z.literal(1),
  id: Identifier('Project pack id'),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  repository: z.object({
    provider: z.enum(['github', 'codeup', 'gitee', 'gitlab']),
    slug: z.string().trim().min(1).max(200),
    baseBranch: Branch.default('main'),
  }).strict(),
  verification: VerificationPlanSchema,
  recipes: z.record(Identifier('Recipe id'), RecipeSchema).default({}),
}).strict().superRefine((pack, context) => {
  for (const [index, layer] of pack.verification.layers.entries()) {
    if (!layer.recipe) {
      if (layer.kind === 'browser-e2e' && layer.status === 'active') {
        context.addIssue({ code: 'custom', path: ['verification', 'layers', index, 'recipe'], message: `Active browser-e2e layer ${layer.id} needs a recipe` })
      }
      continue
    }
    if (!(layer.recipe in pack.recipes)) {
      context.addIssue({ code: 'custom', path: ['verification', 'layers', index, 'recipe'], message: `Layer ${layer.id} references unknown recipe: ${layer.recipe}` })
    }
  }
})
export type ProjectPack = z.infer<typeof ProjectPackSchema>

export const projectPackDir = (stateDir: string): string => join(stateDir, 'project-pack')
export const projectPackPath = (stateDir: string): string => join(projectPackDir(stateDir), 'pack.json')

/** Read and validate one host-owned project pack file. */
export function readProjectPack(path: string): ProjectPack {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(path, 'utf8')) } catch (error) {
    throw new Error(`project pack could not be read from ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return ProjectPackSchema.parse(raw)
}

/** Load the host-owned project pack for a state directory, or undefined when the legacy DSH coding-lane assets apply. */
export function loadProjectPack(stateDir: string): ProjectPack | undefined {
  const path = projectPackPath(stateDir)
  return existsSync(path) ? readProjectPack(path) : undefined
}

/** Validate and write a project pack into the host state directory. */
export function writeProjectPack(stateDir: string, pack: ProjectPack): string {
  const parsed = ProjectPackSchema.parse(pack)
  const path = projectPackPath(stateDir)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`)
  return path
}

/** Install a project pack file or a pack directory (pack.json plus host-owned recipe scripts) into the host state directory. */
export function installProjectPack(source: string, stateDir: string): { pack: ProjectPack; packPath: string; packDir: string } {
  const stat = statSync(source)
  const sourceDir = stat.isDirectory() ? source : dirname(source)
  const sourceFile = stat.isDirectory() ? join(source, 'pack.json') : source
  const pack = readProjectPack(sourceFile)
  const targetDir = projectPackDir(stateDir)
  rmSync(targetDir, { recursive: true, force: true })
  if (stat.isDirectory()) cpSync(sourceDir, targetDir, { recursive: true, force: true })
  else mkdirSync(targetDir, { recursive: true })
  const packPath = projectPackPath(stateDir)
  writeFileSync(packPath, `${JSON.stringify(pack, null, 2)}\n`)
  return { pack, packPath, packDir: targetDir }
}

export interface RecipeRunInput {
  recipeId: string
  head: string
  base: string
  changedPaths: readonly string[]
  workspace: string
  packDir: string
  outDir: string
  subprocess: SubprocessRuntime
  env?: Record<string, string>
  signal?: AbortSignal
  timeoutMs?: number
}

export interface RecipeRunResult {
  ok: boolean
  ran: boolean
  runner: string
  summary: string
  evidencePath: string
  screenshots: string[]
  error?: string
}

function expand(value: string, vars: Record<string, string>): string {
  return value.replace(/{(workspace|packDir|outDir|head|base|changedPaths)}/g, (_match, key: string) => vars[key] ?? '')
}

function parseJson(path: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('recipe result JSON must be an object')
  return raw as Record<string, unknown>
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** Run one host-configured command recipe against the exact ticket worktree and validate its head-bound result. */
export async function runProjectRecipe(input: RecipeRunInput, recipe: Recipe): Promise<RecipeRunResult> {
  mkdirSync(input.outDir, { recursive: true })
  const vars = {
    workspace: input.workspace, packDir: input.packDir, outDir: input.outDir,
    head: input.head, base: input.base, changedPaths: input.changedPaths.join(','),
  }
  const command = expand(recipe.command, vars)
  const args = recipe.args.map(arg => expand(arg, vars))
  const rawCwd = expand(recipe.cwd, vars)
  const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(input.packDir, rawCwd)
  const rawResultPath = expand(recipe.resultPath, vars)
  const resultPath = isAbsolute(rawResultPath) ? rawResultPath : resolve(input.packDir, rawResultPath)
  rmSync(resultPath, { force: true })
  const runner = recipe.runner ?? input.recipeId
  const timeoutMs = Math.min(recipe.timeoutSeconds * 1000, input.timeoutMs ?? recipe.timeoutSeconds * 1000)
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  const run = await captureAsWorker(input.subprocess, [command, ...args], cwd, signal, input.env, { stdout: 1 << 20, stderr: 1 << 18 })
  if (!existsSync(resultPath)) {
    const detail = run.error ?? (run.stderr || run.stdout).trim().slice(-1600)
    return { ok: false, ran: false, runner, evidencePath: resultPath,
      summary: `Recipe ${input.recipeId} did not produce a result (exit ${run.exitCode ?? 'none'})`,
      error: detail || `Recipe ${input.recipeId} did not write ${resultPath}`, screenshots: [] }
  }
  try {
    const result = parseJson(resultPath)
    if (recipe.resultFormat === 'dsh-web-smoke') {
      const evidence = result.evidence && typeof result.evidence === 'object' && !Array.isArray(result.evidence)
        ? result.evidence as Record<string, unknown> : {}
      const ok = result.ok === true && evidence.head === input.head && evidence.expectedHead === input.head && !result.error
      const tabs = Array.isArray(result.tabs) ? result.tabs.filter((tab): tab is { label?: unknown; ok?: unknown } => !!tab && typeof tab === 'object') : []
      const labels = strings(result.labels)
      const summary = [
        labels.length ? `screens: ${labels.join(', ')}` : '',
        tabs.length ? `flows: ${tabs.map(tab => `${String(tab.label ?? '?')}${tab.ok === true ? '✓' : '✗'}`).join(', ')}` : '',
      ].filter(Boolean).join('; ') || 'Real browser UI smoke completed'
      return { ok, ran: true, runner: typeof evidence.runner === 'string' ? evidence.runner : runner,
        summary, evidencePath: resultPath, screenshots: strings(evidence.screenshots),
        ...(ok ? {} : { error: typeof result.error === 'string' && result.error ? result.error : `Real browser UI smoke failed against ${input.head}` }) }
    }
    const resultHead = typeof result.head === 'string' ? result.head : undefined
    const ok = run.exitCode === 0 && result.ok === true && resultHead === input.head && !result.error
    const summary = typeof result.summary === 'string' && result.summary.trim() ? result.summary.trim() : `Recipe ${input.recipeId} completed`
    const error = ok ? undefined
      : typeof result.error === 'string' && result.error ? result.error
        : resultHead !== input.head ? `Recipe result head ${resultHead ?? '(missing)'} does not match ${input.head}`
          : run.error ?? `Recipe ${input.recipeId} failed (exit ${run.exitCode ?? 'none'})`
    return { ok, ran: true, runner: recipe.runner ?? (typeof result.runner === 'string' ? result.runner : input.recipeId),
      summary, evidencePath: resultPath,
      screenshots: strings(result.screenshots), ...(error ? { error } : {}) }
  } catch (error) {
    return { ok: false, ran: true, runner, summary: `Recipe ${input.recipeId} result could not be parsed`,
      evidencePath: resultPath, screenshots: [],
      error: `Could not parse ${resultPath}: ${error instanceof Error ? error.message : String(error)}` }
  }
}
