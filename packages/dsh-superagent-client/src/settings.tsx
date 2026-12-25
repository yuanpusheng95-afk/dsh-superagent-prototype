/** Settings shell: top group tabs over a bounded reading column for the six settings groups. */
import type { KeyboardEvent } from 'react'
import type { StateView } from './api.ts'
import { DeploymentPage, type DeploymentForm } from './deployment.tsx'
import { EvalSettings } from './eval.tsx'
import { ExecutionSettings } from './execution.tsx'
import { EnvironmentPage } from './environment.tsx'
import { PromptsPage } from './prompts.tsx'
import { usePanel } from './provider.tsx'
import { SETTINGS_GROUPS, settingsRoute, type SettingsGroup } from './route.ts'
import { SettingsProvider } from './settings-kit.tsx'
import { SourceSettings } from './source.tsx'

export function SettingsPage({ group, query, state, deploymentForm, onGroup }: {
  group: SettingsGroup; query: { source?: string; version?: string }; state: StateView; deploymentForm: DeploymentForm
  onGroup?: (group: SettingsGroup) => void
}) {
  const { t, navigate } = usePanel()
  const open = (next: SettingsGroup) => onGroup ? onGroup(next) : navigate(settingsRoute(next), true)
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'Home' ? -SETTINGS_GROUPS.length : event.key === 'End' ? SETTINGS_GROUPS.length : 0
    if (!step) return
    event.preventDefault()
    const next = SETTINGS_GROUPS[(index + step + SETTINGS_GROUPS.length) % SETTINGS_GROUPS.length]!
    open(next)
    requestAnimationFrame(() => document.querySelectorAll<HTMLElement>('.dt-settings-link')[SETTINGS_GROUPS.indexOf(next)]?.focus())
  }
  const content = (() => {
    switch (group) {
      case 'source': return <SettingsProvider><SourceSettings {...query.source ? { focus: query.source } : {}} /></SettingsProvider>
      case 'eval': return <SettingsProvider><EvalSettings version={query.version} /></SettingsProvider>
      case 'execution': return <SettingsProvider><ExecutionSettings /></SettingsProvider>
      case 'environment': return <EnvironmentPage />
      case 'prompts': return <PromptsPage />
      case 'deployment': return <DeploymentPage setup={state.setup} form={deploymentForm} />
    }
  })()
  return <div className="dt-settings">
    <nav className="dt-settings-nav" role="tablist" aria-label={t('tab.settings')}>
      {SETTINGS_GROUPS.map((value, index) => <button key={value} id={`dt-settings-tab-${value}`} type="button" role="tab"
        className="dt-settings-link" aria-selected={value === group} aria-current={value === group ? 'page' : undefined}
        aria-controls="dt-settings-panel" tabIndex={value === group ? 0 : -1} onClick={() => open(value)}
        onKeyDown={event => move(event, index)}>{t(`settingsGroup.${value}`)}</button>)}
    </nav>
    <div id="dt-settings-panel" className="dt-settings-body" role="tabpanel" aria-labelledby={`dt-settings-tab-${group}`}>
      {group !== 'environment' && <h2 className="dt-settings-title">{t(`settingsGroup.${group}`)}</h2>}
      {content}
    </div>
  </div>
}
