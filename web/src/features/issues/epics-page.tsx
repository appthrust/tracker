// `/epics`: the epics tree (epic-tree.tsx) under the `?project=` scope. The
// page itself reads one summary per epic; stories and work items load when
// their branch opens. The scope keeps an epic while it, or anything under it,
// is in that project, and then counts only that project's work. Which
// branches are open is remembered per person and workspace, across scopes.
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useEffect } from 'react'
import { issueGroupsQuery } from '../../api/issue-groups'
import type { Filter } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { ActionError, Button, EmptyState, Loading, LoadFailed, useDocumentTitle } from '../../ui'
import { ProjectTabs } from '../projects/project-tabs'
import { setUi } from '../ui-state'
import { EpicTree, type EpicTreeContext } from './epic-tree'
import { NO_PROJECT, ProjectScopeSwitcher } from './projects'
import { useExpandedBranches } from './use-expanded-branches'
import { useReference } from './use-reference'
import { TypeIcon } from './visuals'

export function EpicsPage({ project }: { project?: string }) {
  const { t } = useText()
  const navigate = useNavigate()
  const { me, workspace, statusById, projectById } = useReference()
  const scope = project ?? null
  const scopeFilter: Filter = scope ? { project: [scope] } : {}
  const query = useQuery(issueGroupsQuery(scopeFilter, 'epic'))
  const { expanded, toggle } = useExpandedBranches(workspace.id, me.sub)
  const scopeProject = scope && scope !== NO_PROJECT ? projectById.get(scope) : undefined
  const scopeName = scope === NO_PROJECT ? t('tracker.project.none') : scope ? (scopeProject?.name ?? t('tracker.project.unknown')) : undefined
  useDocumentTitle(scopeName ? `${scopeName} · ${t('tracker.nav.epics')}` : t('tracker.nav.epics'))
  // Like the list and board, the overview hands its scope to the shell (new issues, sidebar links).
  useEffect(() => setUi({ scope }), [scope])

  const defaultProject = scopeProject && !scopeProject.archived ? scopeProject.id : null
  const newEpic = () => setUi({ newIssue: { type: 'epic', projectId: defaultProject } })
  const tree: EpicTreeContext = {
    scope,
    scopeFilter,
    statusById,
    expanded,
    onToggle: toggle,
    // Unscoped, a child starts in its parent's project, as on the issue page.
    onCreate: (parent) => {
      const inherited = parent.projectId ? projectById.get(parent.projectId) : undefined
      const projectId = scope ? defaultProject : inherited && !inherited.archived ? inherited.id : null
      setUi({ newIssue: { type: parent.type === 'epic' ? 'story' : 'task', parent, projectId } })
    },
  }
  const groups = query.data

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6">
        <h1 className="min-w-0 shrink-0 truncate text-[15px] font-semibold text-stone-900">{t('tracker.nav.epics')}</h1>
        <ProjectScopeSwitcher value={scope} many={0} onChange={(next) => void navigate({ to: paths.epics, search: next ? { project: next } : {}, replace: true } as never)} />
        <div className="ml-auto flex items-center gap-1.5">
          <Button tone="primary" size="sm" icon={<Plus />} onClick={newEpic}>
            {t('tracker.epics.newEpic')}
          </Button>
        </div>
      </header>
      {scopeProject ? <ProjectTabs projectId={scopeProject.id} current="epics" /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={query.isFetching || undefined}>
        {/* Keyed by scope: the done and canceled areas start closed in each. */}
        <div key={scope ?? 'all'} className="mx-auto max-w-5xl space-y-3 px-3 py-4 sm:px-6 sm:py-6">
          {!groups ? (
            query.isError ? (
              <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
            ) : (
              <Loading />
            )
          ) : (
            <>
              {query.isError ? <ActionError error={query.error} /> : null}
              {scopeName ? <p className="text-xs text-stone-500">{t('tracker.epics.scoped', { name: scopeName })}</p> : null}
              {groups.some((group) => group.header) ? null : (
                <EmptyState
                  icon={<TypeIcon type="epic" className="size-6" />}
                  title={t('tracker.epics.emptyTitle')}
                  body={t('tracker.epics.emptyBody')}
                  action={
                    <Button tone="primary" icon={<Plus />} onClick={newEpic}>
                      {t('tracker.epics.newEpic')}
                    </Button>
                  }
                />
              )}
              {/* Without epics, stories and issues in none are still reachable. */}
              {groups.length > 0 ? <EpicTree groups={groups} tree={tree} /> : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
