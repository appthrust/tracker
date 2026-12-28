// The work a team is responsible for, across every project: links to its full
// lists and three short previews — issues nobody has taken, work in progress
// and open requests. Each preview is one bounded request and an ordinary
// `Filter`, so its "See all" link opens the same issues. The rows on screen
// are published for the palette and E, like the home page's.
import { useQueries } from '@tanstack/react-query'
import { ListChecks, Plus } from 'lucide-react'
import { issuePreviewQuery } from '../../api/queries'
import type { Filter, IssueSummary, Sort, StatusCategory, Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { levelOf, WORK_ITEM_TYPES } from '../../model/issues'
import { listHref, paths } from '../../routes/paths'
import { ActionError, Button, cn, EmptyState, formatDateTime, formatRelative, HrefLink, LinkButton, Loading, LoadFailed } from '../../ui'
import { ActorAvatar } from '../agents/actor'
import { OpenRequestMarker, RunLine } from '../agents/run-status'
import { QueueSection, useQueueNavigation } from '../home/home-page'
import { HOME_PREVIEW_ROWS } from '../home/queues'
import { ProjectPill } from '../issues/projects'
import { useReference } from '../issues/use-reference'
import { PriorityIcon, StatusIcon, TypeIcon } from '../issues/visuals'
import { setUi, useUi } from '../ui-state'

const OPEN: StatusCategory[] = ['backlog', 'unstarted', 'started']

type QueueId = 'unassigned' | 'started' | 'decisions'

function teamQueues(teamId: string): { id: QueueId; filter: Filter; sort: Sort }[] {
  const team = [teamId]
  return [
    { id: 'unassigned', filter: { team, category: OPEN, assignee: ['none'] }, sort: 'priority' },
    // Work items only: an epic or story stays "started" for as long as anything under it is.
    { id: 'started', filter: { team, category: ['started'], type: [...WORK_ITEM_TYPES] }, sort: 'updated' },
    { id: 'decisions', filter: { team, category: OPEN, request: ['open'] }, sort: 'priority' },
  ]
}

export function TeamWork({ team }: { team: Team }) {
  const { t } = useText()
  const queues = teamQueues(team.id)
  // One row more than shown tells whether there are more.
  const results = useQueries({ queries: queues.map(({ filter, sort }) => issuePreviewQuery(filter, sort, HOME_PREVIEW_ROWS + 1)) })
  const rowsRef = useQueueNavigation(results, team.id)
  const text: Record<QueueId, { title: string; lead: string; empty: string }> = {
    unassigned: { title: t('tracker.teams.unassigned'), lead: t('tracker.teams.unassignedLead'), empty: t('tracker.teams.unassignedEmpty') },
    started: { title: t('tracker.home.started'), lead: t('tracker.home.startedLead'), empty: t('tracker.home.startedEmpty') },
    decisions: { title: t('tracker.home.decisions'), lead: t('tracker.teams.decisionsLead'), empty: t('tracker.home.decisionsEmpty') },
  }
  const scope = [team.id]
  const unassigned = queues.find((queue) => queue.id === 'unassigned')!
  // Always here: a team without open work shows no previews, so no "See all" either.
  const links = [
    [t('tracker.teams.unassigned'), listHref(paths.issues, { filter: unassigned.filter, sort: unassigned.sort })],
    [t('tracker.nav.issues'), listHref(paths.issues, { filter: { team: scope } })],
    [t('tracker.nav.board'), listHref(paths.board, { filter: { team: scope } })],
    [t('tracker.category.backlog'), listHref(paths.issues, { filter: { team: scope, category: ['backlog'] }, sort: 'priority' })],
    [t('tracker.nav.currentSprint'), listHref(paths.currentSprint, { filter: { team: scope, sprint: ['active'] } })],
  ] as const
  const nothingOpen = team.openIssueCount === 0 && results.every((result) => result.data?.items.length === 0)

  return (
    <div ref={rowsRef} className="min-w-0 space-y-8">
      <nav aria-label={t('tracker.teams.browse')} className="flex flex-wrap gap-2">
        {links.map(([label, href]) => (
          <LinkButton key={href} href={href} size="sm">
            {label}
          </LinkButton>
        ))}
      </nav>
      {nothingOpen ? (
        <EmptyState
          icon={<ListChecks />}
          title={t('tracker.teams.workEmptyTitle')}
          body={team.archived ? undefined : t('tracker.teams.workEmptyBody')}
          action={
            team.archived ? undefined : (
              <Button icon={<Plus />} onClick={() => setUi({ newIssue: { teamId: team.id } })}>
                {t('tracker.nav.newIssue')}
              </Button>
            )
          }
        />
      ) : (
        queues.map((queue, index) => {
          const result = results[index]!
          const { title, lead, empty } = text[queue.id]
          return (
            <QueueSection key={queue.id} title={title} lead={lead} count={result.data?.items.length} href={listHref(paths.issues, { filter: queue.filter, sort: queue.sort })}>
              {result.isPending ? (
                <Loading className="rounded-lg border border-line px-4" />
              ) : !result.data ? (
                <LoadFailed error={result.error} onRetry={() => void result.refetch()} />
              ) : (
                <>
                  {result.data.items.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-stone-300 px-4 py-3 text-[13px] text-stone-500">{empty}</p>
                  ) : (
                    <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
                      {result.data.items.slice(0, HOME_PREVIEW_ROWS).map((issue) => (
                        <WorkRow key={issue.id} issue={issue} />
                      ))}
                    </ul>
                  )}
                  {result.isError ? <ActionError error={result.error} className="mt-2" /> : null}
                </>
              )}
            </QueueSection>
          )
        })
      )}
    </div>
  )
}

/** Title first, then what tells the team's work apart: the project and who has it. The link is stretched over the row. */
function WorkRow({ issue }: { issue: IssueSummary }) {
  const { t, locale } = useText()
  const { statusById, projectById } = useReference()
  const focused = useUi((state) => state.focusedId === issue.id)
  const status = statusById.get(issue.statusId)
  const project = issue.projectId ? projectById.get(issue.projectId) : undefined
  const priority = t(`tracker.priority.${issue.priority}`)
  return (
    <li
      onFocus={() => setUi({ focusedId: issue.id })}
      className={cn(
        'relative flex flex-col gap-1.5 px-3 py-2.5 text-[13px] hover:bg-stone-50 sm:px-4',
        focused && 'bg-stone-50 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 flex shrink-0" title={priority}>
          <PriorityIcon priority={issue.priority} />
          <span className="sr-only">{priority}</span>
        </span>
        {levelOf(issue.type) > 0 ? (
          <span className="mt-0.5 flex shrink-0" title={t(`tracker.type.${issue.type}`)}>
            <TypeIcon type={issue.type} />
            <span className="sr-only">{t(`tracker.type.${issue.type}`)}</span>
          </span>
        ) : null}
        <HrefLink
          href={paths.issue(issue.identifier)}
          data-home-issue={issue.id}
          className="line-clamp-2 min-w-0 flex-1 font-medium break-words text-stone-800 after:absolute after:inset-0 hover:text-stone-950 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
        >
          {issue.title}
        </HrefLink>
        <time dateTime={issue.updatedAt} title={formatDateTime(issue.updatedAt, locale)} className="hidden shrink-0 text-xs text-stone-500 sm:block">
          {formatRelative(issue.updatedAt, locale)}
        </time>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500">
        <span className="font-mono tabular-nums">{issue.identifier}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <StatusIcon status={status} />
          <span className="max-w-32 truncate">{status?.name}</span>
        </span>
        {project ? <ProjectPill project={project} /> : null}
        {issue.assignee ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <ActorAvatar actor={issue.assignee} />
            <span className="max-w-40 truncate">{issue.assignee.name}</span>
          </span>
        ) : (
          <span>{t('tracker.property.unassigned')}</span>
        )}
        {issue.activeRun ? <RunLine run={issue.activeRun} variant="row" /> : null}
        <OpenRequestMarker count={issue.openRequestCount} />
      </div>
    </li>
  )
}
