/** Main plugin entry: mounts one Runtime per enabled project and provides the restart callback for deployment account changes. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { orchestratorBasePath } from './app/http.ts'
import { Runtime } from './app/runtime.ts'
import { Config, machineOf, machinesOf, type DeploymentConfig } from './deployment.ts'
import { ProjectRegistry, ProjectSupervisor, WorkerQuota } from './projects.ts'

export const name = 'dsh-superagent'
export const inject = ['agents', 'sessionController', 'sessionPersistence', 'workspaceRegistry', 'permissionPresets', 'tools', 'systemPrompt', 'skills', 'webServer', 'llm', 'subprocess']
export { Config }
export async function apply(ctx: Context, config: DeploymentConfig): Promise<void> {
  const machine = machineOf(config)
  // The management panel provides its own settings UI, so disable DSH's auto-generated settings page.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // Volatile limits update in place without a restart; account changes restart dsh-superagent. DSH's settings service stops
  // serving this entry while dsh-superagent restarts and rereads it only on a configuration write, so trigger `describe()`
  // after restart to keep open configuration forms editable without a page reload.
  // TODO: drop the read once DSH's settings service rereads an entry whose plugin becomes active again.
  const restart = (): void => {
    ctx.fiber.restart().then(() => { ctx.get('settings')?.describe() }).catch((error: unknown) => { ctx.logger.error('dsh-superagent restart failed: %s', String(error)) })
  }
  const machines = machinesOf(config)
  const workerQuota = config.globalWorkerQuota === undefined ? undefined : new WorkerQuota(config.globalWorkerQuota)
  const projectOptions = machines.map(item => ({ id: item.projectId, name: item.projectName, stateDir: item.stateDir, enabled: true, current: item.projectId === machine.projectId }))
  // Create non-primary runtimes first so the primary Runtime's Source host can fan out to its peers as soon as it exists.
  const ordered = [...machines].sort((a, b) => Number(a.projectId === machine.projectId) - Number(b.projectId === machine.projectId))
  const registry = new ProjectRegistry(ordered.map(item => ({ id: item.projectId, name: item.projectName, stateDir: item.stateDir, enabled: true })))
  let primary: Runtime | undefined
  const secondaries: Runtime[] = []
  const supervisor = new ProjectSupervisor(registry, {
    create(project) {
      const projectMachine = machines.find(item => item.projectId === project.id)!
      if (project.id === machine.projectId) {
        // Keep the active project on the legacy root route; also expose its scoped route so a switcher can select it by id.
        primary = new Runtime(ctx, projectMachine, restart, { httpAliases: projectMachine.projectId === 'default' ? [] : [orchestratorBasePath(projectMachine.projectId)], projectOptions, ...(workerQuota ? { workerQuota } : {}) })
        primary.setSourcePeers(secondaries)
        return primary
      }
      // Each additional project gets its own orchestrator service scope and its own HTTP route prefix.
      const isolated = typeof ctx.isolate === 'function' ? ctx.isolate('orchestrator') : ctx
      const secondary = new Runtime(isolated, projectMachine, restart, { httpBasePath: orchestratorBasePath(project.id), projectOptions, ...(workerQuota ? { workerQuota } : {}) })
      secondaries.push(secondary)
      return secondary
    },
    dispose(runtime) { return runtime.stop() },
  })
  ctx.effect(() => async () => { await supervisor.stop() })
  await supervisor.start()
  await Promise.all(supervisor.list().map(({ runtime }) => runtime.ready))
  ctx.logger.info(primary?.configured() ? 'dsh-superagent ready; the Superagent sidebar entry opens the management panel' : `dsh-superagent is waiting for setup: ${primary?.setupProblem?.detail ?? ''}`)
}
export type { Deployment, DeploymentConfig } from './deployment.ts'
export * from './core/index.ts'
