/** The standalone Worker Workspace grouping component: localized metadata and its Runtime start/stop lifecycle. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'

const root = join(import.meta.dirname, '..', 'packages', 'dsh-superagent-worker-workspace')

it('declares the component package with localized titles and descriptions', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string>; files: string[] }
  expect(pkg.name).toBe('dsh-superagent-worker-workspace')
  expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json')
  expect(pkg.files).toContain('locale/*.json')
  const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')) as { meta: { title: string; description: string } }
  const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8')) as { meta: { title: string; description: string } }
  for (const locale of [en, zh]) {
    expect(locale.meta.title.trim()).not.toBe('')
    expect(locale.meta.description.trim()).not.toBe('')
  }
  expect(zh.meta.title).not.toBe(en.meta.title)
  expect(zh.meta.description).not.toBe(en.meta.description)
})

it('starts the Runtime Worker Workspace grouping in an effect and stops it on dispose', async () => {
  const component = await import(/* @vite-ignore */ pathToFileURL(join(root, 'index.js')).href) as {
    name: string; inject: string[]; apply(ctx: unknown): void
  }
  expect(component.name).toBe('dsh-superagent-worker-workspace')
  expect(component.inject).toEqual(['orchestrator'])
  const stop = vi.fn()
  const pending = Promise.withResolvers<() => void>()
  const startWorkerWorkspace = vi.fn(() => pending.promise)
  const cleanups: (() => void)[] = []
  const ctx = {
    orchestrator: { startWorkerWorkspace },
    effect: (fn: () => () => void, label: string) => { expect(label).toBe('worker: workspace'); cleanups.push(fn()); return () => {} },
    logger: { warn: vi.fn() },
  }
  component.apply(ctx)
  expect(startWorkerWorkspace).toHaveBeenCalledTimes(1)
  expect(cleanups).toHaveLength(1)
  cleanups[0]!()
  pending.resolve(stop)
  await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
})

it('stops Runtime grouping again when the component effect is disposed after startup settles', async () => {
  const component = await import(/* @vite-ignore */ pathToFileURL(join(root, 'index.js')).href) as {
    apply(ctx: unknown): void
  }
  const stop = vi.fn()
  const startWorkerWorkspace = vi.fn(async () => stop)
  const cleanups: (() => void)[] = []
  const ctx = {
    orchestrator: { startWorkerWorkspace },
    effect: (fn: () => () => void) => { cleanups.push(fn()); return () => {} },
    logger: { warn: vi.fn() },
  }
  component.apply(ctx)
  await vi.waitFor(() => expect(startWorkerWorkspace).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(cleanups).toHaveLength(1))
  cleanups[0]!()
  expect(stop).toHaveBeenCalledTimes(1)
})
