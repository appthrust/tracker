import { useText } from '../../i18n'
import { WORK_ITEM_TYPES } from '../../model/issues'
import { listHref, paths } from '../../routes/paths'
import { cn, HrefLink } from '../../ui'
import { ProjectSwatch } from '../issues/projects'
import { useReference } from '../issues/use-reference'

type Destination = 'overview' | 'documents' | 'epics' | 'stories' | 'issues' | 'board' | 'view'

/** A project is a scope, not a second list implementation. Each tab is a shareable Tracker URL. */
export function ProjectTabs({ projectId, current, team, milestone }: { projectId: string; current: Destination; team?: string[]; milestone?: string[] }) {
  const { t } = useText()
  const project = useReference().projectById.get(projectId)
  if (!project) return null
  const links = [
    ['overview', t('tracker.projectNav.overview'), paths.project(projectId)],
    ['documents', t('tracker.nav.documents'), paths.documents(projectId)],
    ['epics', t('tracker.nav.epics'), listHref(paths.epics, { project: projectId })],
    ['stories', t('tracker.hierarchy.stories'), listHref(paths.issues, { project: projectId, filter: { type: ['story'], team, milestone } })],
    ['issues', t('tracker.hierarchy.workItems'), listHref(paths.issues, { project: projectId, filter: { type: [...WORK_ITEM_TYPES], team, milestone }, sort: 'priority' })],
    ['board', t('tracker.nav.board'), listHref(paths.board, { project: projectId, filter: { team, milestone } })],
  ] as const
  return (
    <nav aria-label={t('tracker.projectNav.label', { name: project.name })} className="flex min-h-10 shrink-0 items-stretch gap-4 overflow-x-auto border-b border-line bg-white px-4 text-[13px] whitespace-nowrap sm:px-6">
      {current !== 'overview' ? (
        <HrefLink href={paths.project(projectId)} className="hidden max-w-52 shrink-0 items-center gap-2 font-medium text-stone-900 hover:underline lg:flex">
          <ProjectSwatch color={project.color} />
          <span className="truncate">{project.name}</span>
        </HrefLink>
      ) : null}
      {links.map(([key, title, href]) => (
        <HrefLink key={key} href={href} aria-current={key === current ? 'page' : undefined} className={cn('flex shrink-0 items-center border-b-2 py-2', key === current ? 'border-accent font-medium text-accent-strong' : 'border-transparent text-stone-600 hover:text-stone-900')}>
          {title}
        </HrefLink>
      ))}
    </nav>
  )
}
