/** Project switcher shown in both panel shells when the host reports more than one project. */
import { useEffect, useState } from 'react'
import { rememberProjectSelection, setProjectApiBasePath } from './api.ts'
import { usePanel } from './provider.tsx'

export function ProjectSwitcher() {
  const { t, call } = usePanel()
  const [directory, setDirectory] = useState<{ current: string; projects: { id: string; name: string; current: boolean }[] }>()
  useEffect(() => {
    let live = true
    call('GET projects').then(value => { if (live) setDirectory(value) }, () => { /* the main shell reports the host error */ })
    return () => { live = false }
  }, [call])
  if (!directory || directory.projects.length <= 1) return null
  const select = (id: string) => {
    setProjectApiBasePath(id)
    rememberProjectSelection(id)
    window.location.reload()
  }
  return <label className="dt-project-switcher">
    <span>{t('projectSwitcher')}</span>
    <select aria-label={t('projectSwitcher')} value={directory.current} onChange={event => select(event.target.value)}>
      {directory.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select>
  </label>
}
